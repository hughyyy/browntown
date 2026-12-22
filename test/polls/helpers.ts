/**
 * Polls test fixtures: the real app on a throwaway database, with the polls
 * plugin registered explicitly (the orchestrator wires it into `app.ts`).
 * Chat helpers supply the seeded users, signed requests and recording socket.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAccess } from "../../src/server/access.js";
import { buildApp } from "../../src/server/app.js";
import { loadConfig, type LogLevel } from "../../src/server/config.js";
import { openDatabase } from "../../src/server/db.js";
import { createMediaStore } from "../../src/server/media/storage.js";
import pollsPlugin from "../../src/server/plugins/polls.js";
import { Hub } from "../../src/server/realtime/hub.js";
import type { Harness } from "../chat/helpers.js";

export {
  api,
  connect,
  createGroup,
  RecordingSocket,
  seedUser,
  type Harness,
  type SeededUser,
} from "../chat/helpers.js";

export interface PollsHarnessOptions {
  logLevel?: LogLevel;
}

export async function makeHarness(options: PollsHarnessOptions = {}): Promise<Harness> {
  const dir = mkdtempSync(join(tmpdir(), "browntown-polls-"));
  const db = openDatabase({ path: ":memory:" });
  const access = createAccess(db);
  const hub = new Hub(access);
  const media = createMediaStore({ dir: join(dir, "media") });
  const app = await buildApp(
    loadConfig({
      NODE_ENV: "test",
      LOG_LEVEL: options.logLevel ?? "silent",
      MEDIA_DIR: join(dir, "media"),
    }),
    { db, access, hub, media },
  );
  await app.register(pollsPlugin, { prefix: "/api" });
  await app.ready();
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

export interface PollOptionShape {
  id: number;
  label: string;
  addedBy: number | null;
  votes: number;
  voters: number[];
}

export interface PollShape {
  id: number;
  conversationId: number;
  createdBy: number;
  kind: string;
  choice: string;
  question: string;
  closesAt: number;
  closedAt: number | null;
  createdAt: number;
  options: PollOptionShape[];
  myVotes: number[];
}
