/**
 * The admin console (`FR-52`, `D-49`, `D-54`): user management with an audit row
 * per change, invite list/revoke, reset links, the export, and the log tail.
 */
import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import test from "node:test";
import { hashInviteCode } from "../../src/server/auth/invites.js";
import { appendAudit } from "../../src/server/admin/audit.js";
import { logBufferStream } from "../../src/server/admin/log-buffer.js";
import { createAccount, createFixture, loginAs, type AuthFixture } from "./support.js";

const KEY = "0123456789abcdef".repeat(4);
const ADMIN_TOKEN = "admin-live-token-abcdefgh";

interface Console {
  fixture: AuthFixture;
  cookie: string;
  rootId: number;
}

async function consoleFixture(
  t: TestContext,
  env: Record<string, string> = {},
): Promise<Console> {
  const fixture = await createFixture(t, env);
  const root = await createAccount(fixture, { handle: "root", isAdmin: true });
  const cookie = await loginAs(fixture, "root");
  return { fixture, cookie, rootId: root.id };
}

async function auditRows(fixture: AuthFixture, cookie: string, query = "") {
  const response = await fixture.app.inject({
    method: "GET",
    url: `/api/admin/audit${query}`,
    headers: { cookie },
  });
  assert.equal(response.statusCode, 200);
  return response.json() as Array<{
    id: number;
    actorId: number;
    actorHandle: string | null;
    action: string;
    target: string | null;
    detail: string | null;
    ip: string | null;
    at: number;
  }>;
}

test("GET /admin/users lists people, agents and deactivated accounts", async (t) => {
  const { fixture, cookie } = await consoleFixture(t);
  const ada = await createAccount(fixture, { handle: "ada", displayName: "Ada Lovelace" });
  await createAccount(fixture, { handle: "grace", displayName: "Grace Hopper" });
  fixture.db.run(`UPDATE users SET is_active = 0 WHERE handle = 'grace'`);

  const response = await fixture.app.inject({
    method: "GET",
    url: "/api/admin/users",
    headers: { cookie },
  });
  assert.equal(response.statusCode, 200);
  const users = response.json();
  assert.equal(users.length, 3);
  assert.deepEqual(users.map((user: { handle: string }) => user.handle), ["ada", "grace", "root"]);
  const adaRow = users.find((user: { handle: string }) => user.handle === "ada");
  assert.deepEqual(adaRow, {
    id: ada.id,
    handle: "ada",
    displayName: "Ada Lovelace",
    avatarUrl: null,
    kind: "person",
    isAdmin: false,
    isActive: true,
    createdAt: ada.createdAt,
    lastSeenAt: ada.lastSeenAt,
  });
  const graceRow = users.find((user: { handle: string }) => user.handle === "grace");
  assert.equal(graceRow.isActive, false);

  const searched = await fixture.app.inject({
    method: "GET",
    url: "/api/admin/users?q=hop",
    headers: { cookie },
  });
  assert.deepEqual(
    searched.json().map((user: { handle: string }) => user.handle),
    ["grace"],
  );

  const limited = await fixture.app.inject({
    method: "GET",
    url: "/api/admin/users?limit=1",
    headers: { cookie },
  });
  assert.equal(limited.json().length, 1);
});

test("PATCH /admin/users/:id changes a flag or a handle and audits each change", async (t) => {
  const { fixture, cookie, rootId } = await consoleFixture(t);
  const ada = await createAccount(fixture, { handle: "ada" });

  const patched = await fixture.app.inject({
    method: "PATCH",
    url: `/api/admin/users/${ada.id}`,
    headers: { cookie },
    payload: { isAdmin: true },
  });
  assert.equal(patched.statusCode, 200);
  assert.equal(patched.json().isAdmin, true);

  const renamed = await fixture.app.inject({
    method: "PATCH",
    url: `/api/admin/users/${ada.id}`,
    headers: { cookie },
    payload: { handle: "ada_admin" },
  });
  assert.equal(renamed.statusCode, 200);
  assert.equal(renamed.json().handle, "ada_admin");
  assert.equal(renamed.json().isAdmin, true);
  assert.equal(renamed.json().kind, "person");

  const audit = await auditRows(fixture, cookie);
  assert.equal(audit.length, 2);
  assert.deepEqual(
    audit.map((row) => row.action),
    ["user.handle", "user.promote"],
  );
  assert.deepEqual(
    audit.map((row) => row.target),
    ["@ada", "@ada"],
  );
  assert.equal(audit[0].actorId, rootId);
  assert.equal(audit[0].actorHandle, "root");
  assert.equal(audit[0].ip, "127.0.0.x");
  assert.deepEqual(JSON.parse(audit[1].detail ?? "{}"), { isAdmin: true });
});

test("an admin cannot deactivate themselves, and a refused change is not audited", async (t) => {
  const { fixture, cookie, rootId } = await consoleFixture(t);

  const refused = await fixture.app.inject({
    method: "PATCH",
    url: `/api/admin/users/${rootId}`,
    headers: { cookie },
    payload: { isActive: false },
  });
  assert.equal(refused.statusCode, 400);
  assert.equal(refused.json().error.code, "cannot_deactivate_self");
  assert.equal((await auditRows(fixture, cookie)).length, 0);

  const active = await fixture.app.inject({
    method: "GET",
    url: "/api/me",
    headers: { cookie },
  });
  assert.equal(active.statusCode, 200);
});

test("a reset link is targeted, audited, and sets that account's password", async (t) => {
  const { fixture, cookie } = await consoleFixture(t);
  const ada = await createAccount(fixture, { handle: "ada" });

  const minted = await fixture.app.inject({
    method: "POST",
    url: `/api/admin/users/${ada.id}/reset-link`,
    headers: { cookie },
  });
  assert.equal(minted.statusCode, 200);
  const { url, expiresAt } = minted.json();
  assert.match(url, /\/invite\/[A-Za-z0-9_-]{43}$/);
  assert.ok(expiresAt > Date.now());

  const audit = await auditRows(fixture, cookie);
  assert.equal(audit[0].action, "user.reset_link");
  assert.equal(audit[0].target, "@ada");

  const code = String(url).split("/invite/")[1];
  const accepted = await fixture.app.inject({
    method: "POST",
    url: `/api/invites/${code}/accept`,
    payload: { password: "a brand new passphrase" },
  });
  assert.equal(accepted.statusCode, 200);
  assert.equal(accepted.json().user.id, ada.id);
  assert.equal(fixture.db.all(`SELECT id FROM users`).length, 2);

  const login = await fixture.app.inject({
    method: "POST",
    url: "/api/auth/login",
    payload: { handle: "ada", password: "a brand new passphrase" },
  });
  assert.equal(login.statusCode, 200);
});

test("GET /admin/invites lists metadata and DELETE revokes by hash prefix", async (t) => {
  const { fixture, cookie } = await consoleFixture(t);
  const ada = await createAccount(fixture, { handle: "ada" });

  const open = await fixture.app.inject({
    method: "POST",
    url: "/api/invites",
    headers: { cookie },
  });
  const openCode = open.json().invite.code;
  const reset = await fixture.app.inject({
    method: "POST",
    url: `/api/admin/users/${ada.id}/reset-link`,
    headers: { cookie },
  });
  const resetCode = String(reset.json().url).split("/invite/")[1];

  const listed = await fixture.app.inject({
    method: "GET",
    url: "/api/admin/invites",
    headers: { cookie },
  });
  assert.equal(listed.statusCode, 200);
  const invites = listed.json();
  assert.equal(invites.length, 2);
  for (const invite of invites) {
    assert.match(invite.id, /^[0-9a-f]{12}$/);
    assert.equal(typeof invite.createdAt, "number");
    assert.equal(invite.usedAt, null);
    assert.equal(invite.revokedAt, null);
  }
  const openRow = invites.find(
    (invite: { id: string }) => invite.id === hashInviteCode(openCode).slice(0, 12),
  );
  const resetRow = invites.find(
    (invite: { id: string }) => invite.id === hashInviteCode(resetCode).slice(0, 12),
  );
  assert.equal(openRow.targetedHandle, null);
  assert.equal(resetRow.targetedHandle, "ada");

  const revoked = await fixture.app.inject({
    method: "DELETE",
    url: `/api/admin/invites/${openRow.id}`,
    headers: { cookie },
  });
  assert.equal(revoked.statusCode, 204);

  const after = await fixture.app.inject({
    method: "GET",
    url: "/api/admin/invites",
    headers: { cookie },
  });
  const revokedRow = after.json().find((invite: { id: string }) => invite.id === openRow.id);
  assert.equal(typeof revokedRow.revokedAt, "number");

  // A revoked invite cannot create an account.
  const rejected = await fixture.app.inject({
    method: "POST",
    url: `/api/invites/${openCode}/accept`,
    payload: { handle: "latecomer", password: "correct horse battery" },
  });
  assert.equal(rejected.statusCode, 400);
  assert.equal(rejected.json().error.code, "invalid_invite");

  // Revoking twice is idempotent; an unknown or used invite is not.
  const again = await fixture.app.inject({
    method: "DELETE",
    url: `/api/admin/invites/${openRow.id}`,
    headers: { cookie },
  });
  assert.equal(again.statusCode, 204);

  const unknown = await fixture.app.inject({
    method: "DELETE",
    url: "/api/admin/invites/abcdef123456",
    headers: { cookie },
  });
  assert.equal(unknown.statusCode, 404);

  const malformed = await fixture.app.inject({
    method: "DELETE",
    url: "/api/admin/invites/zzzzzz",
    headers: { cookie },
  });
  assert.equal(malformed.statusCode, 404);

  const used = await fixture.app.inject({
    method: "POST",
    url: `/api/invites/${resetCode}/accept`,
    payload: { password: "a brand new passphrase" },
  });
  assert.equal(used.statusCode, 200);
  const usedResetId = hashInviteCode(resetCode).slice(0, 12);
  const conflict = await fixture.app.inject({
    method: "DELETE",
    url: `/api/admin/invites/${usedResetId}`,
    headers: { cookie },
  });
  assert.equal(conflict.statusCode, 409);
  assert.equal(conflict.json().error.code, "invite_used");

  const audit = await auditRows(fixture, cookie);
  const actions = audit.map((row) => row.action);
  assert.ok(actions.includes("invite.revoke"));
  assert.ok(actions.includes("invite.create"));
  assert.ok(actions.includes("user.reset_link"));
});

test("GET /admin/audit is newest-first and pages with before", async (t) => {
  const { fixture, cookie, rootId } = await consoleFixture(t);
  const ada = await createAccount(fixture, { handle: "ada" });

  // Explicit timestamps so the ordering under test cannot depend on the clock.
  for (const [action, at] of [
    ["user.promote", 1_000],
    ["user.deactivate", 2_000],
    ["user.reset_link", 3_000],
  ] as const) {
    appendAudit(fixture.db, {
      actorId: rootId,
      action,
      target: `@${ada.handle}`,
      ip: "127.0.0.1",
      now: at,
    });
  }

  const page1 = await auditRows(fixture, cookie, "?limit=2");
  assert.deepEqual(
    page1.map((row) => row.action),
    ["user.reset_link", "user.deactivate"],
  );
  assert.equal(page1[0].actorHandle, "root");

  const page2 = await auditRows(fixture, cookie, `?limit=2&before=${page1[1].at}`);
  assert.equal(page2.length, 1);
  assert.equal(page2[0].action, "user.promote");
  assert.ok(page2[0].at < page1[1].at);
});

test("GET /admin/export carries metadata and no secret", async (t) => {
  const { fixture, cookie, rootId } = await consoleFixture(t, { TOKEN_ENC_KEY: KEY });
  const ada = await createAccount(fixture, { handle: "ada", displayName: "Ada Lovelace" });

  fixture.db.run(
    `INSERT INTO conversations (kind, name, created_by, created_at) VALUES ('group', 'Team', ?, ?)`,
    rootId,
    Date.now(),
  );
  const conversation = fixture.db.get<{ id: number }>(`SELECT id FROM conversations`);
  fixture.db.run(
    `INSERT INTO conversation_members (conversation_id, user_id, role, joined_at) VALUES (?, ?, 'owner', ?)`,
    conversation?.id ?? 0,
    rootId,
    Date.now(),
  );
  fixture.db.run(
    `INSERT INTO messages (conversation_id, author_id, body, created_at) VALUES (?, ?, 'hello', ?)`,
    conversation?.id ?? 0,
    ada.id,
    Date.now(),
  );

  await fixture.app.inject({
    method: "PUT",
    url: "/api/admin/providers/xai",
    headers: { cookie },
    payload: { token: ADMIN_TOKEN },
  });

  const response = await fixture.app.inject({
    method: "GET",
    url: "/api/admin/export",
    headers: { cookie },
  });
  assert.equal(response.statusCode, 200);
  const exported = response.json();

  assert.deepEqual(Object.keys(exported).sort(), [
    "conversations",
    "exportedAt",
    "functions",
    "invites",
    "providers",
    "users",
  ]);
  assert.equal(exported.users.length, 2);
  assert.equal(exported.users[0].passwordHash, undefined);
  assert.equal(exported.conversations.length, 1);
  assert.deepEqual(exported.conversations[0], {
    id: conversation?.id,
    kind: "group",
    name: "Team",
    postPolicy: "admins",
    isArchived: false,
    createdBy: rootId,
    createdAt: exported.conversations[0].createdAt,
    memberCount: 1,
    messageCount: 1,
  });
  assert.equal(exported.functions.length, 5);
  assert.equal(
    exported.providers.find((entry: { provider: string }) => entry.provider === "xai").last4,
    "efgh",
  );
  assert.equal(exported.invites.length, 0);

  // No hash, no token, no secret key anywhere in the payload.
  const forbidden = /password|secret|token|ciphertext/i;
  const findKeys = (value: unknown, path: string): string[] => {
    if (Array.isArray(value)) return value.flatMap((item, index) => findKeys(item, `${path}[${index}]`));
    if (value !== null && typeof value === "object") {
      return Object.entries(value).flatMap(([key, child]) => [
        ...(forbidden.test(key) ? [`${path}.${key}`] : []),
        ...findKeys(child, `${path}.${key}`),
      ]);
    }
    return [];
  };
  assert.deepEqual(findKeys(exported, "$"), []);
  assert.equal(response.payload.includes(ADMIN_TOKEN), false);
  assert.equal(response.payload.includes("$argon2id"), false);
  assert.equal(response.payload.includes("hello"), false);
});

test("the log buffer redacts secret-bearing keys and the route is admin-only", async (t) => {
  const { fixture, cookie } = await consoleFixture(t);
  const marker = `log-marker-${Date.now()}`;
  logBufferStream.write(
    JSON.stringify({
      level: 30,
      time: Date.now(),
      msg: marker,
      token: "sk-live-secret",
      nested: { password: "hunter2", authorization: "Bearer abc123", keep: "visible" },
    }) + "\n",
  );
  logBufferStream.write("not json");

  const response = await fixture.app.inject({
    method: "GET",
    url: "/api/admin/logs?limit=50",
    headers: { cookie },
  });
  assert.equal(response.statusCode, 200);
  const lines = response.json();
  const line = lines.find((entry: { msg?: string }) => entry.msg === marker);
  assert.ok(line !== undefined);
  assert.equal(line.token, "[redacted]");
  assert.deepEqual(line.nested, {
    password: "[redacted]",
    authorization: "[redacted]",
    keep: "visible",
  });
  assert.equal(response.payload.includes("sk-live-secret"), false);
  assert.equal(response.payload.includes("hunter2"), false);

  const limited = await fixture.app.inject({
    method: "GET",
    url: "/api/admin/logs?limit=1",
    headers: { cookie },
  });
  assert.equal(limited.json().length, 1);
});

test("every admin route refuses a member and an anonymous caller", async (t) => {
  const { fixture, cookie } = await consoleFixture(t);
  await createAccount(fixture, { handle: "ada" });
  const member = await loginAs(fixture, "ada");
  const adaId = fixture.db.get<{ id: number }>(`SELECT id FROM users WHERE handle = 'ada'`)?.id ?? 0;

  const requests = [
    { method: "GET" as const, url: "/api/admin/users" },
    { method: "PATCH" as const, url: `/api/admin/users/${adaId}`, payload: { isAdmin: true } },
    { method: "POST" as const, url: `/api/admin/users/${adaId}/reset-link` },
    { method: "GET" as const, url: "/api/admin/invites" },
    { method: "DELETE" as const, url: "/api/admin/invites/abcdef123456" },
    { method: "GET" as const, url: "/api/admin/audit" },
    { method: "GET" as const, url: "/api/admin/export" },
    { method: "GET" as const, url: "/api/admin/logs" },
  ];
  for (const request of requests) {
    const asMember = await fixture.app.inject({ ...request, headers: { cookie: member } });
    assert.equal(asMember.statusCode, 403, `${request.method} ${request.url}`);
    const anonymous = await fixture.app.inject(request);
    assert.equal(anonymous.statusCode, 401, `anonymous ${request.method} ${request.url}`);
  }

  // The admin still works.
  const still = await fixture.app.inject({
    method: "GET",
    url: "/api/admin/users",
    headers: { cookie },
  });
  assert.equal(still.statusCode, 200);
});
