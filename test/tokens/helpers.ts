/**
 * Fixtures for the tokens tests: a real app on a throwaway database with
 * `tokensPlugin` registered the way the orchestrator will register it, plus
 * seeded accounts and session cookies for route tests.
 */
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import type { FastifyInstance } from "fastify";
import { createAccess } from "../../src/server/access.js";
import { buildApp } from "../../src/server/app.js";
import { loadConfig } from "../../src/server/config.js";
import { openDatabase, type Db } from "../../src/server/db.js";
import { createMediaStore } from "../../src/server/media/storage.js";
import tokensPlugin from "../../src/server/plugins/tokens.js";
import { Hub } from "../../src/server/realtime/hub.js";

export const TEST_ORIGIN = "https://chat.browntown.test";

export interface TokensHarness {
  app: FastifyInstance;
  db: Db;
  dir: string;
}

export async function makeHarness(t: TestContext): Promise<TokensHarness> {
  const dir = mkdtempSync(join(tmpdir(), "browntown-tokens-"));
  const mediaDir = join(dir, "media");
  const config = loadConfig({
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    PUBLIC_ORIGIN: TEST_ORIGIN,
    DATABASE_PATH: join(dir, "browntown.db"),
    MEDIA_DIR: mediaDir,
  });
  const db = openDatabase({ path: join(dir, "browntown.db") });
  const access = createAccess(db);
  const app = await buildApp(config, {
    db,
    access,
    media: createMediaStore({ dir: mediaDir }),
    hub: new Hub(access),
  });
  await app.register(tokensPlugin, { prefix: "/api" });
  await app.ready();
  t.after(async () => {
    await app.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { app, db, dir };
}

export interface InsertUserOptions {
  handle: string;
  isAdmin?: boolean;
  kind?: "person" | "agent";
  isActive?: boolean;
  createdAt?: number;
}

/** Inserts one account row and returns its id. */
export function insertUser(db: Db, options: InsertUserOptions): number {
  const result = db.run(
    `INSERT INTO users (handle, display_name, password_hash, kind, is_admin, is_active, created_at)
     VALUES (?, ?, 'test-hash', ?, ?, ?, ?)`,
    options.handle,
    `Display ${options.handle}`,
    options.kind ?? "person",
    options.isAdmin ? 1 : 0,
    options.isActive === false ? 0 : 1,
    options.createdAt ?? Date.now(),
  );
  return Number(result.lastInsertRowid);
}

export interface SeededUser {
  id: number;
  handle: string;
  sessionId: number;
  cookie: string;
}

let handleCounter = 0;

/** Inserts an active account plus a live session and returns its cookie. */
export function seedUser(
  harness: TokensHarness,
  options: { handle?: string; isAdmin?: boolean; kind?: "person" | "agent" } = {},
): SeededUser {
  const now = Date.now();
  const handle = options.handle ?? `user${++handleCounter}`;
  const userId = insertUser(harness.db, {
    handle,
    isAdmin: options.isAdmin,
    kind: options.kind,
    createdAt: now,
  });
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
    cookie: `bt_session=${token}`,
  };
}

/** One JSON request as a signed-in user (or anonymously when `user` is null). */
export function api(
  harness: TokensHarness,
  user: SeededUser | null,
  method: "GET" | "POST" | "PATCH",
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
