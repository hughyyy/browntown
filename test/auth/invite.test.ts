/**
 * `auth/invites.ts` through the routes.
 *
 * Two shapes, one table: an untargeted invite creates the account whose handle
 * the caller chose; a targeted invite sets the password on the account it names
 * (the one `admin:create` just made, or a reset for an existing handle) and never
 * creates a second account.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { INVITE_TTL_MS, hashInviteCode, mintInvite } from "../../src/server/auth/invites.js";
import {
  TEST_PASSWORD,
  createAccount,
  createFixture,
  createPendingAccount,
  login,
  loginAs,
  type AuthFixture,
} from "./support.js";

const NEW_PASSWORD = "a brand new passphrase";

async function mintAsAdmin(fixture: AuthFixture, cookie: string): Promise<string> {
  const response = await fixture.app.inject({
    method: "POST",
    url: "/api/invites",
    headers: { cookie },
  });
  assert.equal(response.statusCode, 201);
  return response.json().invite.code;
}

function userCount(fixture: AuthFixture): number {
  return fixture.db.all<{ id: number }>(`SELECT id FROM users`).length;
}

test("an untargeted invite creates exactly one account with the caller's handle", async (t) => {
  const fixture = await createFixture(t);
  await createAccount(fixture, { handle: "root", isAdmin: true });
  const cookie = await loginAs(fixture, "root");
  const code = await mintAsAdmin(fixture, cookie);

  const accepted = await fixture.app.inject({
    method: "POST",
    url: `/api/invites/${code}/accept`,
    payload: { handle: "newbie", password: TEST_PASSWORD },
  });
  assert.equal(accepted.statusCode, 200);
  assert.equal(accepted.json().user.handle, "newbie");
  assert.equal(accepted.json().user.isAdmin, false);
  assert.equal(userCount(fixture), 2);

  const stored = fixture.db.get<{ user_id: number | null; used_by: number | null }>(
    `SELECT user_id, used_by FROM invites WHERE code_hash = ?`,
    hashInviteCode(code),
  );
  assert.equal(stored?.user_id, null);
  assert.equal(stored?.used_by, accepted.json().user.id);
});

test("a targeted invite sets the password on its account and creates no second user", async (t) => {
  const fixture = await createFixture(t);
  const root = await createAccount(fixture, { handle: "root", isAdmin: true });
  const ada = createPendingAccount(fixture, "ada");
  const invite = mintInvite(fixture.db, { createdBy: root.id, userId: ada.id });

  // A supplied handle is ignored: this is the defect the targeted invite fixes.
  const accepted = await fixture.app.inject({
    method: "POST",
    url: `/api/invites/${invite.code}/accept`,
    payload: { handle: "second_ada", password: NEW_PASSWORD },
  });
  assert.equal(accepted.statusCode, 200);
  assert.equal(accepted.json().user.id, ada.id);
  assert.equal(accepted.json().user.handle, "ada");
  assert.equal(userCount(fixture), 2);

  const cookie = String(accepted.headers["set-cookie"]).split(";")[0];
  const me = await fixture.app.inject({ method: "GET", url: "/api/me", headers: { cookie } });
  assert.equal(me.statusCode, 200);
  assert.equal(me.json().user.handle, "ada");

  const login1 = await login(fixture, "ada", NEW_PASSWORD);
  assert.equal(login1.statusCode, 200);
  const noSecond = await fixture.db.get(`SELECT id FROM users WHERE handle = 'second_ada'`);
  assert.equal(noSecond, undefined);

  const reused = await fixture.app.inject({
    method: "POST",
    url: `/api/invites/${invite.code}/accept`,
    payload: { password: NEW_PASSWORD },
  });
  assert.equal(reused.statusCode, 400);
  assert.equal(reused.json().error.code, "invalid_invite");
});

test("a targeted reset changes an existing password and signs the other devices out", async (t) => {
  const fixture = await createFixture(t);
  const root = await createAccount(fixture, { handle: "root", isAdmin: true });
  const ada = await createAccount(fixture, { handle: "ada" });
  const otherCookie = await loginAs(fixture, "ada", TEST_PASSWORD);

  const invite = mintInvite(fixture.db, { createdBy: root.id, userId: ada.id });
  const accepted = await fixture.app.inject({
    method: "POST",
    url: `/api/invites/${invite.code}/accept`,
    payload: { password: NEW_PASSWORD },
  });
  assert.equal(accepted.statusCode, 200);
  assert.equal(accepted.json().user.id, ada.id);
  assert.equal(userCount(fixture), 2);

  const other = await fixture.app.inject({
    method: "GET",
    url: "/api/me",
    headers: { cookie: otherCookie },
  });
  assert.equal(other.statusCode, 401);

  const oldPassword = await login(fixture, "ada", TEST_PASSWORD);
  assert.equal(oldPassword.statusCode, 401);
  const newPassword = await login(fixture, "ada", NEW_PASSWORD);
  assert.equal(newPassword.statusCode, 200);
});

test("a targeted invite reactivates a deactivated account", async (t) => {
  const fixture = await createFixture(t);
  const root = await createAccount(fixture, { handle: "root", isAdmin: true });
  const ada = createPendingAccount(fixture, "ada");
  fixture.db.run(`UPDATE users SET is_active = 0 WHERE id = ?`, ada.id);

  const invite = mintInvite(fixture.db, { createdBy: root.id, userId: ada.id });
  const accepted = await fixture.app.inject({
    method: "POST",
    url: `/api/invites/${invite.code}/accept`,
    payload: { password: NEW_PASSWORD },
  });
  assert.equal(accepted.statusCode, 200);

  const row = fixture.db.get<{ is_active: number }>(
    `SELECT is_active FROM users WHERE id = ?`,
    ada.id,
  );
  assert.equal(row?.is_active, 1);
  assert.equal((await login(fixture, "ada", NEW_PASSWORD)).statusCode, 200);
});

test("an expired targeted invite is refused and leaves the password alone", async (t) => {
  const fixture = await createFixture(t);
  const root = await createAccount(fixture, { handle: "root", isAdmin: true });
  const ada = await createAccount(fixture, { handle: "ada" });

  const expired = mintInvite(fixture.db, {
    createdBy: root.id,
    userId: ada.id,
    now: Date.now() - INVITE_TTL_MS - 1000,
  });
  const response = await fixture.app.inject({
    method: "POST",
    url: `/api/invites/${expired.code}/accept`,
    payload: { password: NEW_PASSWORD },
  });
  assert.equal(response.statusCode, 400);
  assert.equal(response.json().error.code, "invalid_invite");
  assert.equal((await login(fixture, "ada", TEST_PASSWORD)).statusCode, 200);
});

test("a malformed code and a used untargeted code are refused", async (t) => {
  const fixture = await createFixture(t);
  await createAccount(fixture, { handle: "root", isAdmin: true });
  const cookie = await loginAs(fixture, "root");

  const malformed = await fixture.app.inject({
    method: "POST",
    url: "/api/invites/not-a-real-code/accept",
    payload: { handle: "anyone", password: TEST_PASSWORD },
  });
  assert.equal(malformed.statusCode, 400);
  assert.equal(malformed.json().error.code, "invalid_invite");

  const code = await mintAsAdmin(fixture, cookie);
  const first = await fixture.app.inject({
    method: "POST",
    url: `/api/invites/${code}/accept`,
    payload: { handle: "first_one", password: TEST_PASSWORD },
  });
  assert.equal(first.statusCode, 200);

  const second = await fixture.app.inject({
    method: "POST",
    url: `/api/invites/${code}/accept`,
    payload: { handle: "second_one", password: TEST_PASSWORD },
  });
  assert.equal(second.statusCode, 400);
  assert.equal(second.json().error.code, "invalid_invite");
  assert.equal(
    fixture.db.get(`SELECT id FROM users WHERE handle = 'second_one'`),
    undefined,
  );
});

test("an untargeted invite still needs a valid handle and password", async (t) => {
  const fixture = await createFixture(t);
  await createAccount(fixture, { handle: "root", isAdmin: true });
  const cookie = await loginAs(fixture, "root");
  const code = await mintAsAdmin(fixture, cookie);

  const noHandle = await fixture.app.inject({
    method: "POST",
    url: `/api/invites/${code}/accept`,
    payload: { password: TEST_PASSWORD },
  });
  assert.equal(noHandle.statusCode, 400);
  assert.equal(noHandle.json().error.code, "invalid_handle");

  const badHandle = await fixture.app.inject({
    method: "POST",
    url: `/api/invites/${code}/accept`,
    payload: { handle: "No Spaces Allowed", password: TEST_PASSWORD },
  });
  assert.equal(badHandle.statusCode, 400);
  assert.equal(badHandle.json().error.code, "invalid_handle");

  const short = await fixture.app.inject({
    method: "POST",
    url: `/api/invites/${code}/accept`,
    payload: { handle: "shorty", password: "elevenchars" },
  });
  assert.equal(short.statusCode, 400);
  assert.equal(short.json().error.code, "invalid_password");

  // None of the attempts consumed the invite.
  const used = fixture.db.get<{ used_at: number | null }>(`SELECT used_at FROM invites`);
  assert.equal(used?.used_at, null);

  const accepted = await fixture.app.inject({
    method: "POST",
    url: `/api/invites/${code}/accept`,
    payload: { handle: "shorty", password: TEST_PASSWORD },
  });
  assert.equal(accepted.statusCode, 200);
  assert.equal(accepted.json().user.handle, "shorty");
});

test("minting a targeted invite records the target, not the code", async (t) => {
  const fixture = await createFixture(t);
  const root = await createAccount(fixture, { handle: "root", isAdmin: true });
  const ada = createPendingAccount(fixture, "ada");
  const invite = mintInvite(fixture.db, { createdBy: root.id, userId: ada.id });

  assert.match(invite.code, /^[A-Za-z0-9_-]{43}$/);
  const stored = fixture.db.get<{ code_hash: string; user_id: number | null }>(
    `SELECT code_hash, user_id FROM invites`,
  );
  assert.equal(stored?.code_hash, hashInviteCode(invite.code));
  assert.notEqual(stored?.code_hash, invite.code);
  assert.equal(stored?.user_id, ada.id);
  assert.equal(
    fixture.db.get(`SELECT code_hash FROM invites WHERE code_hash = ?`, invite.code),
    undefined,
  );
});
