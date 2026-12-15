/**
 * Fixtures for the observability tests: the real app on a throwaway database
 * with INFO logging on, so every event reaches the pino multistream and the
 * admin console's `logBuffer` exactly as it does in production.
 *
 * `observabilityPlugin` and `clientEventsPlugin` are registered here because
 * `src/server/app.ts` belongs to the orchestrator; both are default exports
 * meant to be registered there.
 */
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { createAccess } from "../../src/server/access.js";
import { LOG_BUFFER_LIMIT, logBuffer, type LogLine } from "../../src/server/admin/log-buffer.js";
import { buildApp } from "../../src/server/app.js";
import { loadConfig } from "../../src/server/config.js";
import { openDatabase, type Db } from "../../src/server/db.js";
import { createMediaStore } from "../../src/server/media/storage.js";
import clientEventsPlugin from "../../src/server/plugins/client-events.js";
import observabilityPlugin from "../../src/server/plugins/observability.js";
import { Hub } from "../../src/server/realtime/hub.js";

export interface ObservabilityHarness {
  app: FastifyInstance;
  db: Db;
  dir: string;
  close(): Promise<void>;
}

export async function makeHarness(): Promise<ObservabilityHarness> {
  const dir = mkdtempSync(join(tmpdir(), "browntown-observe-"));
  const config = loadConfig({
    NODE_ENV: "test",
    LOG_LEVEL: "info",
    PUBLIC_ORIGIN: "https://chat.browntown.test",
    DATABASE_PATH: join(dir, "browntown.db"),
    MEDIA_DIR: join(dir, "media"),
  });
  const db = openDatabase({ path: join(dir, "browntown.db") });
  const access = createAccess(db);
  const app = await buildApp(config, {
    db,
    access,
    media: createMediaStore({ dir: join(dir, "media") }),
    hub: new Hub(access),
  });
  await app.register(observabilityPlugin);
  await app.register(clientEventsPlugin, { prefix: "/api" });
  await app.ready();
  return {
    app,
    db,
    dir,
    async close() {
      await app.close();
      db.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

export interface ObsUser {
  id: number;
  handle: string;
  sessionId: number;
  cookie: string;
}

/** Inserts an active account plus a live session; returns its cookie. */
export function seedUser(
  harness: ObservabilityHarness,
  options: { handle: string; isAdmin?: boolean },
): ObsUser {
  const now = Date.now();
  const user = harness.db.run(
    `INSERT INTO users (handle, display_name, password_hash, is_admin, created_at)
     VALUES (?, ?, 'test-hash', ?, ?)`,
    options.handle,
    `Display ${options.handle}`,
    options.isAdmin ? 1 : 0,
    now,
  );
  const userId = Number(user.lastInsertRowid);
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
    handle: options.handle,
    sessionId: Number(session.lastInsertRowid),
    cookie: `bt_session=${token}`,
  };
}

/** Every buffered line carrying `event`, oldest first. */
export function eventsNamed(event: string): LogLine[] {
  return logBuffer
    .recent(LOG_BUFFER_LIMIT)
    .filter((line) => line.event === event);
}
