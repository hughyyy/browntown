import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { loadBuiltins } from "../../src/server/miniapps/loader.js";
import {
  api,
  appZip,
  createGameApp,
  createGroup,
  installApp,
  ledgerFor,
  makeHarness,
  manifestFor,
  seedUser,
  uploadZip,
  zipFromEntries,
} from "./helpers.js";

test("admin uploads a valid zip, installed disabled, audited, files extracted", async (t) => {
  const harness = await makeHarness();
  t.after(() => harness.close());
  const admin = seedUser(harness, { handle: "admin", isAdmin: true });
  const manifest = manifestFor({ id: "coin-duel", name: "Coin Duel" });

  const response = await uploadZip(harness, admin, appZip(manifest));
  assert.equal(response.statusCode, 201, response.body);
  const body = response.json<{ app: { id: string; enabled: boolean; builtin: boolean; maxStake: number; maxPayout: number } }>();
  assert.equal(body.app.id, "coin-duel");
  assert.equal(body.app.enabled, false);
  assert.equal(body.app.builtin, false);
  assert.equal(body.app.maxStake, 20);
  assert.equal(body.app.maxPayout, 0);
  assert.equal(existsSync(join(harness.uploadDir, "coin-duel", "index.html")), true);

  const audit = harness.db.all<{ action: string; target: string }>(
    `SELECT action, target FROM admin_audit ORDER BY id`,
  );
  assert.deepEqual(audit, [{ action: "miniapp.install", target: "coin-duel" }]);

  const list = await api(harness, admin, "GET", "/api/admin/miniapps");
  assert.equal(list.statusCode, 200);
  assert.equal(list.json<{ apps: unknown[] }>().apps.length, 1);
});

test("zip install rejects oversize, too many files, bad type, traversal and symlinks", async (t) => {
  const harness = await makeHarness();
  t.after(() => harness.close());
  const admin = seedUser(harness, { handle: "admin", isAdmin: true });
  const manifest = manifestFor({ id: "bad-app" });

  const oversize = await uploadZip(
    harness,
    admin,
    appZip(manifest, { "big.txt": "a".repeat(2 * 1024 * 1024 + 1) }),
  );
  assert.equal(oversize.statusCode, 400, oversize.body);

  const tooMany: Record<string, string> = {};
  for (let i = 0; i < 51; i += 1) tooMany[`f${i}.txt`] = "x";
  const many = await uploadZip(harness, admin, appZip(manifestFor({ id: "many" }), tooMany));
  assert.equal(many.statusCode, 400, many.body);

  const badType = await uploadZip(
    harness,
    admin,
    appZip(manifestFor({ id: "badtype" }), { "evil.sh": "#!/bin/sh" }),
  );
  assert.equal(badType.statusCode, 400, badType.body);

  const traversal = await uploadZip(
    harness,
    admin,
    zipFromEntries({
      "manifest.json": JSON.stringify(manifestFor({ id: "trav" })),
      "index.html": "<html></html>",
      "../evil.js": "x",
    }),
  );
  assert.equal(traversal.statusCode, 400, traversal.body);

  const absolute = await uploadZip(
    harness,
    admin,
    zipFromEntries({
      "manifest.json": JSON.stringify(manifestFor({ id: "abs" })),
      "index.html": "<html></html>",
      "/evil.js": "x",
    }),
  );
  assert.equal(absolute.statusCode, 400, absolute.body);

  const symlinkZip = zipFromEntries(
    {
      "manifest.json": JSON.stringify(manifestFor({ id: "link" })),
      "index.html": "<html></html>",
      "link.js": "target.js",
    },
    { attrs: { "link.js": (0o120777 << 16) >>> 0 } },
  );
  const symlink = await uploadZip(harness, admin, symlinkZip);
  assert.equal(symlink.statusCode, 400, symlink.body);

  const noManifest = await uploadZip(
    harness,
    admin,
    zipFromEntries({ "index.html": "<html></html>" }),
  );
  assert.equal(noManifest.statusCode, 400, noManifest.body);

  const noEntry = await uploadZip(
    harness,
    admin,
    zipFromEntries({
      "manifest.json": JSON.stringify(manifestFor({ id: "noentry" })),
      "other.html": "<html></html>",
    }),
  );
  assert.equal(noEntry.statusCode, 400, noEntry.body);

  const count = harness.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM miniapps`)?.n;
  assert.equal(count, 0);
  assert.equal(existsSync(join(harness.uploadDir, "trav")), false);
});

test("re-upload replaces an uploaded app only while no session is open", async (t) => {
  const harness = await makeHarness();
  t.after(() => harness.close());
  const admin = seedUser(harness, { handle: "admin", isAdmin: true });
  const owner = seedUser(harness, { handle: "owner" });
  const manifest = manifestFor({ id: "replace-me" });

  const first = await uploadZip(harness, admin, appZip(manifest));
  assert.equal(first.statusCode, 201);
  await api(harness, admin, "PATCH", "/api/admin/miniapps/replace-me", { enabled: true });
  const groupId = await createGroup(harness, owner, "Group");
  const opened = await api(harness, owner, "POST", "/api/miniapps/replace-me/sessions", {
    conversationId: groupId,
  });
  assert.equal(opened.statusCode, 201, opened.body);

  const blocked = await uploadZip(
    harness,
    admin,
    appZip({ ...manifest, version: "0.2.0" }),
  );
  assert.equal(blocked.statusCode, 409, blocked.body);
  assert.equal(blocked.json<{ error: { code: string } }>().error.code, "session_open");

  // Cancel the session, then replacement succeeds and resets enabled to false.
  const sessionId = opened.json<{ session: { id: number } }>().session.id;
  assert.equal(
    (await api(harness, owner, "POST", `/api/miniapps/sessions/${sessionId}/cancel`)).statusCode,
    200,
  );
  const replaced = await uploadZip(
    harness,
    admin,
    appZip({ ...manifest, version: "0.2.0" }),
  );
  assert.equal(replaced.statusCode, 201, replaced.body);
  assert.equal(replaced.json<{ app: { version: string; enabled: boolean } }>().app.version, "0.2.0");
  assert.equal(replaced.json<{ app: { enabled: boolean } }>().app.enabled, false);
});

test("admin update toggles enabled and channel allow-list with audit rows", async (t) => {
  const harness = await makeHarness();
  t.after(() => harness.close());
  const admin = seedUser(harness, { handle: "admin", isAdmin: true });
  const owner = seedUser(harness, { handle: "owner" });
  const manifest = await installApp(harness, admin, { id: "chan-app" });
  const channel = await api(harness, admin, "POST", "/api/conversations", {
    kind: "channel",
    name: "games",
    postPolicy: "everyone",
  });
  assert.equal(channel.statusCode, 201, channel.body);
  const channelId = channel.json<{ conversation: { id: number } }>().conversation.id;

  const patched = await api(harness, admin, "PATCH", `/api/admin/miniapps/${manifest.id}`, {
    enabled: true,
    channelIds: [channelId],
  });
  assert.equal(patched.statusCode, 200, patched.body);
  assert.equal(patched.json<{ app: { enabled: boolean; channelIds: number[] } }>().app.enabled, true);
  assert.deepEqual(
    patched.json<{ app: { channelIds: number[] } }>().app.channelIds,
    [channelId],
  );

  const group = await createGroup(harness, owner, "Not allowed");
  const denied = await api(harness, owner, "POST", `/api/miniapps/${manifest.id}/sessions`, {
    conversationId: group,
  });
  assert.equal(denied.statusCode, 403, denied.body);
  assert.equal(denied.json<{ error: { code: string } }>().error.code, "app_not_allowed");

  const allowed = await api(harness, owner, "POST", `/api/miniapps/${manifest.id}/sessions`, {
    conversationId: channelId,
  });
  assert.equal(allowed.statusCode, 201, allowed.body);

  const audits = harness.db.all<{ action: string }>(
    `SELECT action FROM admin_audit ORDER BY id`,
  );
  assert.deepEqual(audits.map((row) => row.action), ["miniapp.install", "miniapp.update"]);
});

test("only admins reach the admin mini-app routes (403 for members)", async (t) => {
  const harness = await makeHarness();
  t.after(() => harness.close());
  const admin = seedUser(harness, { handle: "admin", isAdmin: true });
  const member = seedUser(harness, { handle: "member" });
  const app = await installApp(harness, admin, { id: "locked" });

  const checks = [
    await api(harness, member, "GET", "/api/admin/miniapps"),
    await uploadZip(harness, member, appZip(manifestFor({ id: "x" }))),
    await api(harness, member, "PATCH", `/api/admin/miniapps/${app.id}`, { enabled: true }),
    await api(harness, member, "DELETE", `/api/admin/miniapps/${app.id}`),
    await api(harness, member, "GET", "/api/admin/miniapps/sessions"),
    await api(harness, member, "POST", "/api/admin/miniapps/sessions/1/cancel"),
  ];
  for (const response of checks) {
    assert.equal(response.statusCode, 403, response.body);
  }
});

test("delete is allowed for uploaded apps without sessions and refused for builtins", async (t) => {
  const harness = await makeHarness();
  t.after(() => harness.close());
  const admin = seedUser(harness, { handle: "admin", isAdmin: true });
  const app = await installApp(harness, admin, { id: "deleteme" });
  assert.equal(existsSync(join(harness.uploadDir, app.id)), true);

  const deleted = await api(harness, admin, "DELETE", `/api/admin/miniapps/${app.id}`);
  assert.equal(deleted.statusCode, 204, deleted.body);
  assert.equal(existsSync(join(harness.uploadDir, app.id)), false);
  assert.equal(harness.db.get(`SELECT id FROM miniapps WHERE id = ?`, app.id), undefined);

  // Refused while a session is open; allowed once the session is cancelled.
  const withSession = await installApp(harness, admin, { id: "with-session" });
  await api(harness, admin, "PATCH", `/api/admin/miniapps/${withSession.id}`, { enabled: true });
  const groupId = await createGroup(harness, admin, "Temp group");
  const opened = await api(harness, admin, "POST", `/api/miniapps/${withSession.id}/sessions`, {
    conversationId: groupId,
  });
  assert.equal(opened.statusCode, 201, opened.body);
  const sessionId = opened.json<{ session: { id: number } }>().session.id;
  const whileOpen = await api(harness, admin, "DELETE", `/api/admin/miniapps/${withSession.id}`);
  assert.equal(whileOpen.statusCode, 409, whileOpen.body);
  assert.equal(whileOpen.json<{ error: { code: string } }>().error.code, "session_open");
  await api(harness, admin, "POST", `/api/admin/miniapps/sessions/${sessionId}/cancel`);
  const afterClose = await api(harness, admin, "DELETE", `/api/admin/miniapps/${withSession.id}`);
  assert.equal(afterClose.statusCode, 204, afterClose.body);

  harness.db.run(
    `INSERT INTO miniapps
       (id, name, version, description, entry, icon, manifest_json, max_stake, max_payout,
        enabled, builtin, storage_bytes, installed_by, installed_at, updated_at)
     VALUES ('builtin-one', 'Builtin', '0.1.0', NULL, 'index.html', NULL, ?, 20, 0, 1, 1, 0, NULL, 1, 1)`,
    JSON.stringify(manifestFor({ id: "builtin-one" })),
  );
  const refused = await api(harness, admin, "DELETE", "/api/admin/miniapps/builtin-one");
  assert.equal(refused.statusCode, 409, refused.body);
  assert.equal(refused.json<{ error: { code: string } }>().error.code, "builtin_app");
});

test("builtin loader upserts valid apps from MINIAPPS_DIR and logs broken manifests", async (t) => {
  const harness = await makeHarness();
  t.after(() => harness.close());
  const admin = seedUser(harness, { handle: "admin", isAdmin: true });
  const dir = join(harness.dir, "custom-builtins");
  mkdirSync(join(dir, "roulette"), { recursive: true });
  writeFileSync(
    join(dir, "roulette", "manifest.json"),
    JSON.stringify(
      manifestFor({
        id: "roulette",
        name: "Roulette",
        players: { min: 1, max: 10 },
        maxStake: 20,
        maxPayout: 2000,
      }),
    ),
  );
  mkdirSync(join(dir, "broken"), { recursive: true });
  writeFileSync(join(dir, "broken", "manifest.json"), "{not json");

  const logs: { level: string; event: unknown; error: unknown }[] = [];
  const logger = {
    info(entry: Record<string, unknown>) {
      logs.push({ level: "info", event: entry.event, error: entry.error });
    },
    warn(entry: Record<string, unknown>) {
      logs.push({ level: "warn", event: entry.event, error: entry.error });
    },
    error(entry: Record<string, unknown>) {
      logs.push({ level: "error", event: entry.event, error: entry.error });
    },
  };
  const result = loadBuiltins(harness.db, { dir, logger, now: 1234 });
  assert.deepEqual(result, { loaded: 1, skipped: 1 });
  const row = harness.db.get<{
    id: string;
    builtin: number;
    enabled: number;
    max_payout: number;
  }>(`SELECT id, builtin, enabled, max_payout FROM miniapps WHERE id = 'roulette'`);
  assert.deepEqual(row, { id: "roulette", builtin: 1, enabled: 1, max_payout: 2000 });
  assert.equal(logs.some((entry) => entry.level === "error" && entry.event === "miniapp.installed"), true);

  // Running again updates in place instead of duplicating.
  const second = loadBuiltins(harness.db, { dir, logger, now: 2345 });
  assert.equal(second.loaded, 1);
  const count = harness.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM miniapps`)?.n;
  assert.equal(count, 1);

  // Builtin appears in admin list as builtin and enabled.
  const list = await api(harness, admin, "GET", "/api/admin/miniapps");
  assert.equal(list.statusCode, 200);
  const apps = list.json<{ apps: { id: string; builtin: boolean; enabled: boolean }[] }>().apps;
  assert.equal(apps.find((app) => app.id === "roulette")?.builtin, true);
  assert.equal(ledgerFor(harness, admin.id).length, 0);
});

test("uploaded app from the admin route can be played end to end", async (t) => {
  const harness = await makeHarness();
  t.after(() => harness.close());
  const admin = seedUser(harness, { handle: "admin", isAdmin: true });
  const owner = seedUser(harness, { handle: "owner" });
  const manifest = await createGameApp(harness, admin, {
    id: "e2e",
    permissions: ["members", "stake", "settle"],
    maxStake: 20,
    maxPayout: 0,
  });
  const groupId = await createGroup(harness, owner, "E2E");
  const opened = await api(harness, owner, "POST", `/api/miniapps/${manifest.id}/sessions`, {
    conversationId: groupId,
  });
  assert.equal(opened.statusCode, 201, opened.body);
  const sessionId = opened.json<{ session: { id: number } }>().session.id;
  assert.equal(
    (await api(harness, owner, "POST", `/api/miniapps/sessions/${sessionId}/stake`, { amount: 5 })).statusCode,
    200,
  );
  const settled = await api(harness, owner, "POST", `/api/miniapps/sessions/${sessionId}/settle`, {
    payouts: [{ userId: owner.id, amount: 5 }],
  });
  assert.equal(settled.statusCode, 200, settled.body);
  assert.equal(settled.json<{ session: { status: string } }>().session.status, "settled");
});
