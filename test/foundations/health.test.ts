/**
 * `/healthz` contract: 200 with a real `SELECT 1`, 503 when the database throws.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { FastifyInstance } from "fastify";
import { createAccess } from "../../src/server/access.js";
import { buildApp } from "../../src/server/app.js";
import { loadConfig } from "../../src/server/config.js";
import { openDatabase, type Db, type SqlValue } from "../../src/server/db.js";
import { createMediaStore } from "../../src/server/media/storage.js";
import { Hub } from "../../src/server/realtime/hub.js";

function config() {
  return loadConfig({ NODE_ENV: "test", LOG_LEVEL: "silent" });
}

test("/healthz reports the database and version", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "browntown-health-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const db = openDatabase({ path: join(dir, "browntown.db") });
  const access = createAccess(db);
  const app = await buildApp(config(), {
    db,
    access,
    media: createMediaStore({ dir: join(dir, "media") }),
    hub: new Hub(access),
  });
  t.after(async () => {
    await app.close();
    db.close();
  });

  const response = await app.inject({ method: "GET", url: "/healthz" });
  assert.equal(response.statusCode, 200);
  const body = response.json();
  assert.equal(body.ok, true);
  assert.equal(body.db, "ok");
  assert.equal(typeof body.version, "string");
  assert.ok(body.version.length > 0);
});

test("/healthz answers 503 when the database is unreachable", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "browntown-health-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const db = openDatabase({ path: join(dir, "browntown.db") });
  const broken: Db = {
    ...db,
    get<T>(_sql: string, ..._params: SqlValue[]): T | undefined {
      throw new Error("database is down");
    },
  };
  const access = createAccess(broken);
  const app: FastifyInstance = await buildApp(config(), {
    db: broken,
    access,
    media: createMediaStore({ dir: join(dir, "media") }),
    hub: new Hub(access),
  });
  t.after(async () => {
    await app.close();
    db.close();
  });

  const response = await app.inject({ method: "GET", url: "/healthz" });
  assert.equal(response.statusCode, 503);
  const body = response.json();
  assert.equal(body.ok, false);
  assert.equal(body.db, "error");
});

test("unknown API paths get the JSON error shape", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "browntown-404-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const db = openDatabase({ path: join(dir, "browntown.db") });
  const access = createAccess(db);
  const app = await buildApp(config(), {
    db,
    access,
    media: createMediaStore({ dir: join(dir, "media") }),
    hub: new Hub(access),
  });
  t.after(async () => {
    await app.close();
    db.close();
  });

  const response = await app.inject({ method: "GET", url: "/api/nope" });
  assert.equal(response.statusCode, 404);
  assert.deepEqual(response.json(), {
    error: { code: "not_found", message: "Not found" },
  });
});
