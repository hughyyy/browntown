/**
 * Harness for the realtime integration tests: a real server on an ephemeral
 * port, a real SQLite file, and a `ws` client that buffers frames so a test can
 * wait for one without racing the socket.
 */
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import WebSocket, { type RawData } from "ws";
import type { FastifyInstance } from "fastify";
import type { ClientFrame, ServerFrame } from "../../src/shared/protocol.js";
import { createAccess } from "../../src/server/access.js";
import { buildApp } from "../../src/server/app.js";
import { loadConfig } from "../../src/server/config.js";
import { openDatabase, type Db } from "../../src/server/db.js";
import { createMediaStore } from "../../src/server/media/storage.js";
import { Hub } from "../../src/server/realtime/hub.js";
import { SESSION_COOKIE } from "../../src/server/auth/cookie.js";

export interface RealtimeHarness {
  app: FastifyInstance;
  db: Db;
  hub: Hub;
  /** `ws://127.0.0.1:<port>/ws` */
  url: string;
  close(): Promise<void>;
}

export async function startHarness(): Promise<RealtimeHarness> {
  const dir = mkdtempSync(join(tmpdir(), "browntown-realtime-"));
  const db = openDatabase({ path: join(dir, "browntown.db") });
  const access = createAccess(db);
  const hub = new Hub(access);
  const app = await buildApp(loadConfig({ NODE_ENV: "test", LOG_LEVEL: "silent" }), {
    db,
    access,
    hub,
    media: createMediaStore({ dir: join(dir, "media") }),
  });
  await app.listen({ port: 0, host: "127.0.0.1" });
  const address = app.server.address();
  if (address === null || typeof address === "string") {
    throw new Error("server did not bind a TCP port");
  }
  return {
    app,
    db,
    hub,
    url: `ws://127.0.0.1:${(address as AddressInfo).port}/ws`,
    async close(): Promise<void> {
      await app.close();
      db.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

export interface SeededUser {
  id: number;
  handle: string;
  /** Raw cookie value; the database only holds its SHA-256. */
  token: string;
  sessionId: number;
}

export function seedUser(db: Db, handle: string): SeededUser {
  const at = Date.now();
  const user = db.run(
    "INSERT INTO users (handle, display_name, password_hash, created_at) VALUES (?, ?, ?, ?)",
    handle,
    handle[0]?.toUpperCase() + handle.slice(1),
    "test-password-hash",
    at,
  );
  const id = Number(user.lastInsertRowid);
  const token = randomBytes(24).toString("base64url");
  const tokenHash = createHash("sha256").update(token).digest("hex");
  const session = db.run(
    `INSERT INTO sessions (user_id, token_hash, created_at, last_used_at, expires_at)
     VALUES (?, ?, ?, ?, ?)`,
    id,
    tokenHash,
    at,
    at,
    at + 24 * 60 * 60 * 1000,
  );
  return { id, handle, token, sessionId: Number(session.lastInsertRowid) };
}

export function createDm(db: Db, a: SeededUser, b: SeededUser): number {
  const at = Date.now();
  const key = `${Math.min(a.id, b.id)}:${Math.max(a.id, b.id)}`;
  const conversation = db.run(
    "INSERT INTO conversations (kind, dm_key, created_by, created_at) VALUES ('dm', ?, ?, ?)",
    key,
    a.id,
    at,
  );
  const id = Number(conversation.lastInsertRowid);
  for (const user of [a, b]) {
    db.run(
      "INSERT INTO conversation_members (conversation_id, user_id, joined_at) VALUES (?, ?, ?)",
      id,
      user.id,
      at,
    );
  }
  return id;
}

/** The notes-to-self conversation (`FR-44`, `D-36`): a DM with no other member. */
export function createSelfConversation(db: Db, user: SeededUser): number {
  const at = Date.now();
  const conversation = db.run(
    "INSERT INTO conversations (kind, dm_key, created_by, created_at) VALUES ('dm', ?, ?, ?)",
    `${user.id}:${user.id}`,
    user.id,
    at,
  );
  const id = Number(conversation.lastInsertRowid);
  db.run(
    "INSERT INTO conversation_members (conversation_id, user_id, joined_at) VALUES (?, ?, ?)",
    id,
    user.id,
    at,
  );
  return id;
}

export function createChannel(db: Db, creator: SeededUser, name: string): number {
  const result = db.run(
    `INSERT INTO conversations (kind, name, created_by, created_at)
     VALUES ('channel', ?, ?, ?)`,
    name,
    creator.id,
    Date.now(),
  );
  return Number(result.lastInsertRowid);
}

export function addMessage(
  db: Db,
  conversationId: number,
  authorId: number,
  body: string,
): number {
  const result = db.run(
    `INSERT INTO messages (conversation_id, author_id, body, created_at)
     VALUES (?, ?, ?, ?)`,
    conversationId,
    authorId,
    body,
    Date.now(),
  );
  return Number(result.lastInsertRowid);
}

type FrameOf<T extends ServerFrame["t"]> = Extract<ServerFrame, { t: T }>;

interface Waiter {
  check(): boolean;
}

/** A `ws` client with a frame buffer; every wait is a scan of that buffer. */
export class WsClient {
  readonly socket: WebSocket;
  readonly frames: ServerFrame[] = [];
  private readonly consumed = new Set<number>();
  private readonly waiters: Waiter[] = [];
  private closeInfo: { code: number; reason: string } | null = null;
  private readonly closeWaiters: Array<(info: { code: number; reason: string }) => void> = [];

  constructor(socket: WebSocket) {
    this.socket = socket;
    socket.on("message", (data: RawData) => {
      this.frames.push(JSON.parse(String(data)) as ServerFrame);
      this.flush();
    });
    socket.on("close", (code, reason) => {
      this.closeInfo = { code, reason: reason.toString() };
      for (const waiter of this.closeWaiters.splice(0)) waiter(this.closeInfo);
    });
  }

  send(frame: ClientFrame): void {
    this.socket.send(JSON.stringify(frame));
  }

  /** First unconsumed frame of `type` matching `predicate`, or a timeout. */
  waitFor<T extends ServerFrame["t"]>(
    type: T,
    predicate?: (frame: FrameOf<T>) => boolean,
    timeoutMs = 3_000,
  ): Promise<FrameOf<T>> {
    const found = this.take(type, predicate);
    if (found !== undefined) return Promise.resolve(found);

    return new Promise<FrameOf<T>>((resolve, reject) => {
      const waiter: Waiter = {
        check: () => {
          const match = this.take(type, predicate);
          if (match === undefined) return false;
          clearTimeout(timer);
          resolve(match);
          return true;
        },
      };
      const timer = setTimeout(() => {
        this.waiters.splice(this.waiters.indexOf(waiter), 1);
        reject(new Error(`timed out after ${timeoutMs} ms waiting for "${type}"`));
      }, timeoutMs);
      this.waiters.push(waiter);
    });
  }

  /** How many frames of `type` arrived, consumed or not. */
  count(type: ServerFrame["t"], predicate?: (frame: ServerFrame) => boolean): number {
    return this.frames.filter(
      (frame) => frame.t === type && (predicate === undefined || predicate(frame)),
    ).length;
  }

  waitForClose(timeoutMs = 3_000): Promise<{ code: number; reason: string }> {
    if (this.closeInfo !== null) return Promise.resolve(this.closeInfo);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`timed out after ${timeoutMs} ms waiting for close`));
      }, timeoutMs);
      this.closeWaiters.push((info) => {
        clearTimeout(timer);
        resolve(info);
      });
    });
  }

  close(): Promise<{ code: number; reason: string }> {
    if (this.closeInfo !== null) return Promise.resolve(this.closeInfo);
    const closed = this.waitForClose();
    this.socket.close();
    return closed;
  }

  private take<T extends ServerFrame["t"]>(
    type: T,
    predicate?: (frame: FrameOf<T>) => boolean,
  ): FrameOf<T> | undefined {
    for (let index = 0; index < this.frames.length; index += 1) {
      if (this.consumed.has(index)) continue;
      const frame = this.frames[index];
      if (frame.t !== type) continue;
      const candidate = frame as FrameOf<T>;
      if (predicate !== undefined && !predicate(candidate)) continue;
      this.consumed.add(index);
      return candidate;
    }
    return undefined;
  }

  private flush(): void {
    for (const waiter of [...this.waiters]) {
      if (!waiter.check()) continue;
      this.waiters.splice(this.waiters.indexOf(waiter), 1);
    }
  }
}

/** Opens an authenticated socket; resolves once the upgrade is complete. */
export function openSocket(url: string, token: string): Promise<WsClient> {
  const socket = new WebSocket(url, {
    headers: { cookie: `${SESSION_COOKIE}=${token}` },
  });
  const client = new WsClient(socket);
  return new Promise((resolve, reject) => {
    socket.once("open", () => resolve(client));
    socket.once("error", reject);
    socket.once("unexpected-response", (_request, response) => {
      response.resume();
      reject(new Error(`upgrade refused with ${response.statusCode}`));
    });
  });
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
