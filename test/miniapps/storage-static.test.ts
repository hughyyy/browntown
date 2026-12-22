import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  api,
  createGameApp,
  createGroup,
  installApp,
  makeHarness,
  manifestFor,
  seedUser,
} from "./helpers.js";

test("storage round-trip, per-channel isolation, size and 32-key quota", async (t) => {
  const harness = await makeHarness();
  t.after(() => harness.close());
  const admin = seedUser(harness, { handle: "admin", isAdmin: true });
  const alice = seedUser(harness, { handle: "alice" });
  const bob = seedUser(harness, { handle: "bob" });
  const carol = seedUser(harness, { handle: "carol" });
  const app = await createGameApp(harness, admin, { id: "store-app" });
  const groupId = await createGroup(harness, alice, "Store", [bob.id]);
  const group2 = await createGroup(harness, alice, "Other", []);

  const put = await api(harness, alice, "PUT", `/api/miniapps/${app.id}/storage`, {
    conversationId: groupId,
    key: "high-score",
    value: { score: 7 },
  });
  assert.equal(put.statusCode, 200, put.body);
  assert.deepEqual(put.json(), { ok: true });

  const getBob = await api(
    harness,
    bob,
    "GET",
    `/api/miniapps/${app.id}/storage?conversationId=${groupId}&key=high-score`,
  );
  assert.equal(getBob.statusCode, 200, getBob.body);
  assert.deepEqual(getBob.json(), { value: { score: 7 } });

  const absent = await api(
    harness,
    alice,
    "GET",
    `/api/miniapps/${app.id}/storage?conversationId=${groupId}&key=missing`,
  );
  assert.deepEqual(absent.json(), { value: null });

  // Per-conversation isolation.
  const otherChannel = await api(
    harness,
    alice,
    "GET",
    `/api/miniapps/${app.id}/storage?conversationId=${group2}&key=high-score`,
  );
  assert.deepEqual(otherChannel.json(), { value: null });

  // Non-members are refused.
  const forbiddenGet = await api(
    harness,
    carol,
    "GET",
    `/api/miniapps/${app.id}/storage?conversationId=${groupId}&key=high-score`,
  );
  assert.equal(forbiddenGet.statusCode, 404);
  const forbiddenPut = await api(harness, carol, "PUT", `/api/miniapps/${app.id}/storage`, {
    conversationId: groupId,
    key: "x",
    value: 1,
  });
  assert.equal(forbiddenPut.statusCode, 404);

  const longKey = await api(harness, alice, "PUT", `/api/miniapps/${app.id}/storage`, {
    conversationId: groupId,
    key: "k".repeat(65),
    value: 1,
  });
  assert.equal(longKey.statusCode, 400, longKey.body);

  const huge = await api(harness, alice, "PUT", `/api/miniapps/${app.id}/storage`, {
    conversationId: groupId,
    key: "huge",
    value: "x".repeat(8192),
  });
  assert.equal(huge.statusCode, 409, huge.body);
  assert.equal(huge.json<{ error: { code: string } }>().error.code, "storage_quota");

  // 32 keys per app per channel; overwriting an existing key still works.
  for (let i = 0; i < 31; i += 1) {
    const response = await api(harness, alice, "PUT", `/api/miniapps/${app.id}/storage`, {
      conversationId: groupId,
      key: `k${i}`,
      value: i,
    });
    assert.equal(response.statusCode, 200, response.body);
  }
  const over = await api(harness, alice, "PUT", `/api/miniapps/${app.id}/storage`, {
    conversationId: groupId,
    key: "one-too-many",
    value: 1,
  });
  assert.equal(over.statusCode, 409, over.body);
  assert.equal(over.json<{ error: { code: string } }>().error.code, "storage_quota");
  const overwrite = await api(harness, alice, "PUT", `/api/miniapps/${app.id}/storage`, {
    conversationId: groupId,
    key: "k0",
    value: 99,
  });
  assert.equal(overwrite.statusCode, 200, overwrite.body);
  assert.deepEqual(
    (
      await api(harness, alice, "GET", `/api/miniapps/${app.id}/storage?conversationId=${groupId}&key=k0`)
    ).json(),
    { value: 99 },
  );

  const adminList = await api(harness, admin, "GET", "/api/admin/miniapps");
  const appRow = adminList
    .json<{ apps: { id: string; storageBytes: number }[] }>()
    .apps.find((entry) => entry.id === app.id);
  assert.equal((appRow?.storageBytes ?? 0) > 0, true);

  // Storage permission is required.
  const noStorage = await createGameApp(harness, admin, {
    id: "no-storage",
    permissions: ["members"],
  });
  const denied = await api(harness, alice, "PUT", `/api/miniapps/${noStorage.id}/storage`, {
    conversationId: groupId,
    key: "k",
    value: 1,
  });
  assert.equal(denied.statusCode, 403, denied.body);
  assert.equal(denied.json<{ error: { code: string } }>().error.code, "forbidden");
});

test("static serving sets headers/CSP, refuses traversal and hides disabled apps", async (t) => {
  const harness = await makeHarness();
  t.after(() => harness.close());
  const admin = seedUser(harness, { handle: "admin", isAdmin: true });
  const app = await createGameApp(
    harness,
    admin,
    { id: "static-app", icon: "logo.svg" },
    { "logo.svg": "<svg xmlns='http://www.w3.org/2000/svg'></svg>", "plain.txt": "hi" },
  );
  await installApp(harness, admin, { id: "off-app" });

  const html = await harness.app.inject({ method: "GET", url: "/miniapps/static-app/index.html" });
  assert.equal(html.statusCode, 200, html.body);
  assert.match(html.headers["content-type"] ?? "", /^text\/html/);
  assert.equal(html.headers["x-content-type-options"], "nosniff");
  assert.equal(html.headers["cache-control"], "private, no-cache");
  assert.equal(
    html.headers["content-security-policy"],
    "default-src 'self' data: blob:; script-src 'self' 'unsafe-inline'; " +
      "style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; " +
      "connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'",
  );
  assert.equal(html.headers["x-frame-options"], "SAMEORIGIN");
  assert.equal(html.headers["access-control-allow-origin"], "*");
  assert.equal(html.headers["cross-origin-resource-policy"], "cross-origin");
  assert.match(html.body, /test/);

  const js = await harness.app.inject({ method: "GET", url: "/miniapps/static-app/app.js" });
  assert.equal(js.statusCode, 200);
  assert.match(js.headers["content-type"] ?? "", /^text\/javascript/);
  assert.equal(js.headers["cache-control"], "private, max-age=300");
  assert.equal(js.headers["x-content-type-options"], "nosniff");

  const svg = await harness.app.inject({ method: "GET", url: "/miniapps/static-app/logo.svg" });
  assert.equal(svg.statusCode, 200);
  assert.equal(svg.headers["content-type"], "image/svg+xml");

  const missing = await harness.app.inject({ method: "GET", url: "/miniapps/static-app/nope.js" });
  assert.equal(missing.statusCode, 404);

  const traversalUrls = [
    "/miniapps/static-app/../manifest.json",
    "/miniapps/static-app/%2e%2e/%2e%2e/package.json",
    "/miniapps/static-app/sub/../../manifest.json",
    "/miniapps/static-app/%2e%2e%2fmanifest.json",
    "/miniapps/static-app/%5c..%5cmanifest.json",
  ];
  for (const url of traversalUrls) {
    const response = await harness.app.inject({ method: "GET", url });
    assert.equal(response.statusCode, 404, `${url} -> ${response.statusCode}`);
  }

  const disabled = await harness.app.inject({ method: "GET", url: "/miniapps/off-app/index.html" });
  assert.equal(disabled.statusCode, 404);
  const unknown = await harness.app.inject({ method: "GET", url: "/miniapps/nope/index.html" });
  assert.equal(unknown.statusCode, 404);
  assert.equal(app.id, "static-app");
});

test("built-in loader picks up apps from MINIAPPS_DIR at boot and serves them", async (t) => {
  const builtinsDir = mkdtempSync(join(tmpdir(), "browntown-builtins-"));
  t.after(() => rmSync(builtinsDir, { recursive: true, force: true }));
  mkdirSync(join(builtinsDir, "boot-game"), { recursive: true });
  writeFileSync(
    join(builtinsDir, "boot-game", "manifest.json"),
    JSON.stringify(
      manifestFor({
        id: "boot-game",
        name: "Boot Game",
        players: { min: 1, max: 2 },
        maxStake: 15,
        maxPayout: 100,
      }),
    ),
  );
  writeFileSync(
    join(builtinsDir, "boot-game", "index.html"),
    "<!doctype html><html><body><p>boot</p></body></html>",
  );

  const harness = await makeHarness({ miniappsDir: builtinsDir });
  t.after(() => harness.close());

  const row = harness.db.get<{
    id: string;
    builtin: number;
    enabled: number;
    max_stake: number;
    max_payout: number;
  }>(`SELECT id, builtin, enabled, max_stake, max_payout FROM miniapps WHERE id = 'boot-game'`);
  assert.deepEqual(row, {
    id: "boot-game",
    builtin: 1,
    enabled: 1,
    max_stake: 15,
    max_payout: 100,
  });

  const response = await harness.app.inject({ method: "GET", url: "/miniapps/boot-game/index.html" });
  assert.equal(response.statusCode, 200, response.body);
  assert.match(response.body, /boot/);
  assert.equal(
    response.headers["content-security-policy"]?.includes("connect-src 'none'"),
    true,
  );
  assert.equal(
    (await api(harness, seedUser(harness, { handle: "u1" }), "GET", "/api/admin/miniapps")).statusCode,
    403,
  );
});
