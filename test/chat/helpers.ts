/**
 * Shared fixtures for the chat tests: a real app on an in-memory database, one
 * seeded account per test user, the `bt_session` cookie that authenticates it,
 * and a recording hub socket.
 *
 * Nothing is mocked below the HTTP boundary: routes, services, SQLite, FTS and
 * the hub are the real ones, so a test failure is a product failure.
 */
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance, HTTPMethods } from "fastify";
import { serverFrameSchema, type ServerFrame } from "../../src/shared/protocol.js";
import { createAccess } from "../../src/server/access.js";
import { buildApp } from "../../src/server/app.js";
import { loadConfig } from "../../src/server/config.js";
import { openDatabase, type Db } from "../../src/server/db.js";
import { createMediaStore, type MediaStore } from "../../src/server/media/storage.js";
import { Hub, type HubSocket } from "../../src/server/realtime/hub.js";

export interface Harness {
  app: FastifyInstance;
  db: Db;
  hub: Hub;
  /** Temp directory holding the database (in memory) and `media/`. */
  dir: string;
  media: MediaStore;
  close(): Promise<void>;
}

export interface SeededUser {
  id: number;
  handle: string;
  sessionId: number;
  token: string;
  cookie: string;
}

export interface ConversationShape {
  id: number;
  kind: string;
  name: string | null;
  isSelf: boolean;
  avatarUrl: string | null;
  joined: boolean;
  role: string | null;
  postPolicy: string;
  isArchived: boolean;
  unreadCount: number;
  unreadMentions: number;
  lastMessage: { id: number; body: string; attachmentKinds: string[] } | null;
  members: { id: number; role: string }[];
  peer: {
    id: number;
    handle: string;
    displayName: string;
    presence: string;
    avatarUrl: string | null;
  } | null;
}

export interface MessageShape {
  id: number;
  conversationId: number;
  authorId: number;
  body: string;
  createdAt: number;
  editedAt: number | null;
  deletedAt: number | null;
  attachments: {
    id: number;
    kind: string;
    url: string;
    transcription: {
      status: string;
      text: string | null;
      language: string | null;
      confidence: number | null;
    } | null;
  }[];
  mentions: number[];
  mentionSpans: { userId: number; start: number; length: number }[];
  reactions: { emoji: string; userIds: number[] }[];
}

export interface ErrorShape {
  error: { code: string; message: string };
}

export async function makeHarness(): Promise<Harness> {
  const dir = mkdtempSync(join(tmpdir(), "browntown-chat-"));
  const db = openDatabase({ path: ":memory:" });
  const access = createAccess(db);
  const hub = new Hub(access);
  const media = createMediaStore({ dir: join(dir, "media") });
  // The config and the store must agree: avatar replacement deletes through
  // `config.mediaDir`, exactly as `index.ts` wires them.
  const app = await buildApp(
    loadConfig({ NODE_ENV: "test", LOG_LEVEL: "silent", MEDIA_DIR: join(dir, "media") }),
    {
      db,
      access,
      hub,
      media,
    },
  );
  return {
    app,
    db,
    hub,
    dir,
    media,
    async close() {
      await app.close();
      db.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

let handleCounter = 0;

/** Inserts an active account plus a live session, and returns its cookie. */
export function seedUser(
  harness: Harness,
  options: { handle?: string; isAdmin?: boolean } = {},
): SeededUser {
  const now = Date.now();
  const handle = options.handle ?? `user${++handleCounter}`;
  const user = harness.db.run(
    `INSERT INTO users (handle, display_name, password_hash, is_admin, created_at)
     VALUES (?, ?, 'test-hash', ?, ?)`,
    handle,
    `Display ${handle}`,
    options.isAdmin ? 1 : 0,
    now,
  );
  const userId = Number(user.lastInsertRowid);
  // 32 random bytes => 64 hex chars, the AUTH session token shape.
  const token = randomBytes(32).toString("hex");
  const session = harness.db.run(
    `INSERT INTO sessions (user_id, token_hash, created_at, last_used_at, expires_at)
     VALUES (?, ?, ?, ?, ?)`,
    userId,
    createHash("sha256").update(token).digest("hex"),
    now,
    now,
    now + 30 * 24 * 60 * 60 * 1000,
  );
  return {
    id: userId,
    handle,
    sessionId: Number(session.lastInsertRowid),
    token,
    cookie: `bt_session=${token}`,
  };
}

/** One JSON request as a signed-in user (or anonymously when `user` is null). */
export function api(
  harness: Harness,
  user: SeededUser | null,
  method: HTTPMethods,
  url: string,
  payload?: unknown,
) {
  return harness.app.inject({
    method,
    url,
    headers: {
      ...(user === null ? {} : { cookie: user.cookie }),
      ...(payload === undefined ? {} : { "content-type": "application/json" }),
    },
    payload: payload === undefined ? undefined : JSON.stringify(payload),
  });
}

/** Creates a group through the API; returns its id and the 201 response body. */
export async function createGroup(
  harness: Harness,
  owner: SeededUser,
  name: string,
  memberIds: number[] = [],
): Promise<number> {
  const response = await api(harness, owner, "POST", "/api/conversations", {
    kind: "group",
    name,
    memberIds,
  });
  if (response.statusCode !== 201) {
    throw new Error(`group creation failed: ${response.statusCode} ${response.body}`);
  }
  const { conversation } = response.json<{ conversation: ConversationShape }>();
  return conversation.id;
}

export class RecordingSocket implements HubSocket {
  readonly readyState = 1;
  readonly frames: ServerFrame[] = [];
  closed: { code: number | undefined; reason: string | undefined } | null = null;

  send(data: string): void {
    this.frames.push(serverFrameSchema.parse(JSON.parse(data)));
  }

  close(code?: number, reason?: string): void {
    this.closed = { code, reason };
  }
}

/** Registers a fake socket for a seeded user and returns it. */
export function connect(harness: Harness, user: SeededUser): RecordingSocket {
  const socket = new RecordingSocket();
  harness.hub.register(socket, { userId: user.id, sessionId: user.sessionId });
  return socket;
}
