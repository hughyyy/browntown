/**
 * Fixtures for the mini-app server tests: the real app on an in-memory
 * database with the miniapps plugin registered explicitly (the orchestrator
 * registers it in `app.ts` at merge), plus a temp upload/builtin directory.
 */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { strToU8, zipSync, type Zippable } from "fflate";
import { createAccess } from "../../src/server/access.js";
import { buildApp } from "../../src/server/app.js";
import { loadConfig, type LogLevel } from "../../src/server/config.js";
import { openDatabase } from "../../src/server/db.js";
import { createMediaStore } from "../../src/server/media/storage.js";
import miniappsPlugin from "../../src/server/plugins/miniapps.js";
import { Hub } from "../../src/server/realtime/hub.js";
import {
  api,
  connect,
  createGroup,
  RecordingSocket,
  seedUser,
  type Harness,
  type SeededUser,
} from "../chat/helpers.js";

export { api, connect, createGroup, RecordingSocket, seedUser };
export type { Harness, SeededUser };

export interface MiniHarness extends Harness {
  uploadDir: string;
  builtinsDir: string;
}

export interface MiniHarnessOptions {
  miniappsDir?: string;
  logLevel?: LogLevel;
}

export async function makeHarness(options: MiniHarnessOptions = {}): Promise<MiniHarness> {
  const dir = mkdtempSync(join(tmpdir(), "browntown-miniapps-"));
  const previousDir = process.env.MINIAPPS_DIR;
  const previousUpload = process.env.MINIAPPS_UPLOAD_DIR;
  const builtinsDir = options.miniappsDir ?? join(dir, "builtins");
  mkdirSync(builtinsDir, { recursive: true });
  process.env.MINIAPPS_DIR = builtinsDir;
  delete process.env.MINIAPPS_UPLOAD_DIR;

  const db = openDatabase({ path: ":memory:" });
  const access = createAccess(db);
  const hub = new Hub(access);
  const mediaDir = join(dir, "media");
  const media = createMediaStore({ dir: mediaDir });
  const app = await buildApp(
    loadConfig({ NODE_ENV: "test", LOG_LEVEL: options.logLevel ?? "silent", MEDIA_DIR: mediaDir }),
    { db, access, hub, media },
  );
  await app.register(miniappsPlugin);
  await app.ready();

  return {
    app,
    db,
    hub,
    dir,
    media,
    uploadDir: join(dir, "miniapps"),
    builtinsDir,
    async close() {
      await app.close();
      db.close();
      rmSync(dir, { recursive: true, force: true });
      if (previousDir === undefined) delete process.env.MINIAPPS_DIR;
      else process.env.MINIAPPS_DIR = previousDir;
      if (previousUpload === undefined) delete process.env.MINIAPPS_UPLOAD_DIR;
      else process.env.MINIAPPS_UPLOAD_DIR = previousUpload;
    },
  };
}

export interface TestManifest {
  id: string;
  name: string;
  version: string;
  description?: string;
  entry: string;
  icon?: string;
  players: { min: number; max: number };
  permissions: string[];
  maxStake?: number;
  maxPayout?: number;
}

export function manifestFor(overrides: Partial<TestManifest> = {}): TestManifest {
  return {
    id: overrides.id ?? `app-${++appCounter}`,
    name: overrides.name ?? "Test App",
    version: overrides.version ?? "0.1.0",
    ...(overrides.description === undefined ? {} : { description: overrides.description }),
    entry: overrides.entry ?? "index.html",
    ...(overrides.icon === undefined ? {} : { icon: overrides.icon }),
    players: overrides.players ?? { min: 1, max: 4 },
    permissions: overrides.permissions ?? ["members", "stake", "settle", "storage", "state"],
    ...(overrides.maxStake === undefined ? {} : { maxStake: overrides.maxStake }),
    ...(overrides.maxPayout === undefined ? {} : { maxPayout: overrides.maxPayout }),
  };
}

let appCounter = 0;

export function zipFromEntries(
  entries: Record<string, string | Uint8Array>,
  options: { attrs?: Record<string, number> } = {},
): Uint8Array {
  const zippable: Zippable = {};
  for (const [name, value] of Object.entries(entries)) {
    const data = typeof value === "string" ? strToU8(value) : value;
    const attrs = options.attrs?.[name];
    zippable[name] = attrs === undefined ? data : [data, { os: 3, attrs }];
  }
  return zipSync(zippable);
}

export function appZip(
  manifest: TestManifest | Record<string, unknown>,
  extra: Record<string, string | Uint8Array> = {},
): Uint8Array {
  return zipFromEntries({
    "manifest.json": JSON.stringify(manifest),
    "index.html": "<!doctype html><html><body><h1>test</h1></body></html>",
    "app.js": "console.log('test');",
    "style.css": "body { color: red; }",
    ...extra,
  });
}

export async function uploadZip(
  harness: MiniHarness,
  user: SeededUser,
  zip: Uint8Array,
  field = "file",
) {
  const boundary = `----bt-${Math.random().toString(16).slice(2)}`;
  const header = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="${field}"; filename="app.zip"\r\n` +
      "Content-Type: application/zip\r\n\r\n",
  );
  const footer = Buffer.from(`\r\n--${boundary}--\r\n`);
  return harness.app.inject({
    method: "POST",
    url: "/api/admin/miniapps",
    headers: {
      cookie: user.cookie,
      "content-type": `multipart/form-data; boundary=${boundary}`,
    },
    payload: Buffer.concat([header, Buffer.from(zip), footer]),
  });
}

export async function installApp(
  harness: MiniHarness,
  admin: SeededUser,
  overrides: Partial<TestManifest> = {},
  extraFiles: Record<string, string | Uint8Array> = {},
): Promise<TestManifest> {
  const manifest = manifestFor(overrides);
  const response = await uploadZip(harness, admin, appZip(manifest, extraFiles));
  if (response.statusCode !== 201) {
    throw new Error(`install failed: ${response.statusCode} ${response.body}`);
  }
  return manifest;
}

export async function enableApp(
  harness: MiniHarness,
  admin: SeededUser,
  appId: string,
  channelIds?: number[],
): Promise<void> {
  const response = await api(harness, admin, "PATCH", `/api/admin/miniapps/${appId}`, {
    enabled: true,
    ...(channelIds === undefined ? {} : { channelIds }),
  });
  if (response.statusCode !== 200) {
    throw new Error(`enable failed: ${response.statusCode} ${response.body}`);
  }
}

export async function createGameApp(
  harness: MiniHarness,
  admin: SeededUser,
  overrides: Partial<TestManifest> = {},
  extraFiles: Record<string, string | Uint8Array> = {},
): Promise<TestManifest> {
  const manifest = await installApp(harness, admin, overrides, extraFiles);
  await enableApp(harness, admin, manifest.id);
  return manifest;
}

export function stakesFor(harness: MiniHarness, userId: number): number[] {
  return harness.db
    .all<{ amount: number }>(
      `SELECT amount FROM game_stakes WHERE user_id = ? ORDER BY id`,
      userId,
    )
    .map((row) => row.amount);
}

export function ledgerFor(
  harness: MiniHarness,
  userId: number,
): { delta: number; reason: string; refType: string | null; refId: string | null }[] {
  return harness.db
    .all<{
      delta: number;
      reason: string;
      ref_type: string | null;
      ref_id: string | null;
    }>(
      `SELECT delta, reason, ref_type, ref_id FROM token_ledger
        WHERE user_id = ? ORDER BY id`,
      userId,
    )
    .map((row) => ({
      delta: row.delta,
      reason: row.reason,
      refType: row.ref_type,
      refId: row.ref_id,
    }));
}
