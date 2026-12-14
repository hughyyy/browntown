/**
 * `sessions/service.ts` and the session routes (`FR-2`, `FR-39`, `D-23`):
 * sliding lifetime, the five-minute write interval, revocation and its effect
 * on the next request.
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  SESSION_TTL_MS,
  createSessionService,
  touchSession,
} from "../../src/server/sessions/service.js";
import {
  TEST_PASSWORD,
  createAccount,
  createFixture,
  login,
  loginAs,
  sessionCookie,
} from "./support.js";

test("tokens are stored as SHA-256 only", async (t) => {
  const fixture = await createFixture(t);
  const account = await createAccount(fixture, { handle: "ada" });
  const { token, session } = createSessionService(fixture.db).create(account.id, "test agent");

  const row = fixture.db.get<{ token_hash: string }>(
    `SELECT token_hash FROM sessions WHERE id = ?`,
    session.id,
  );
  assert.match(row?.token_hash ?? "", /^[0-9a-f]{64}$/);
  assert.notEqual(row?.token_hash, token);
  assert.equal(token.length, 43);
});

test("touch writes at most once per five minutes and slides the expiry", async (t) => {
  const fixture = await createFixture(t);
  const account = await createAccount(fixture, { handle: "ada" });

  let clock = 1_000_000_000;
  const sessions = createSessionService(fixture.db, { now: () => clock });
  const { token, session } = sessions.create(account.id, null);
  assert.equal(session.expiresAt, clock + SESSION_TTL_MS);

  assert.equal(touchSession(fixture.db, session.id, clock + 4 * 60_000), false);
  assert.equal(touchSession(fixture.db, session.id, clock + 5 * 60_000), true);

  const row = fixture.db.get<{ last_used_at: number; expires_at: number }>(
    `SELECT last_used_at, expires_at FROM sessions WHERE id = ?`,
    session.id,
  );
  assert.equal(row?.last_used_at, clock + 5 * 60_000);
  assert.equal(row?.expires_at, clock + 5 * 60_000 + SESSION_TTL_MS);

  clock += 5 * 60_000;
  assert.notEqual(sessions.validate(token), null);
  // Past the row's (slid) expiry, whatever the cookie says.
  clock = Number(row?.expires_at) + 1;
  assert.equal(sessions.validate(token), null);
});

test("GET /sessions lists devices and marks the caller's own", async (t) => {
  const fixture = await createFixture(t);
  await createAccount(fixture, { handle: "ada" });

  await login(fixture, "ada", TEST_PASSWORD);
  const cookie = await loginAs(fixture, "ada", TEST_PASSWORD);

  const response = await fixture.app.inject({
    method: "GET",
    url: "/api/sessions",
    headers: { cookie },
  });
  assert.equal(response.statusCode, 200);
  const sessions = response.json().sessions;
  assert.equal(sessions.length, 2);
  assert.equal(sessions.filter((entry: { current: boolean }) => entry.current).length, 1);
  assert.equal(sessions[0].device, "Chrome on macOS");
  assert.equal(typeof sessions[0].lastUsedAt, "number");
  assert.equal(typeof sessions[0].id, "number");
});

test("revoking another session 401s its cookie but not the caller's", async (t) => {
  const fixture = await createFixture(t);
  await createAccount(fixture, { handle: "ada" });

  const otherCookie = await loginAs(fixture, "ada", TEST_PASSWORD);
  const cookie = await loginAs(fixture, "ada", TEST_PASSWORD);

  const listed = await fixture.app.inject({
    method: "GET",
    url: "/api/sessions",
    headers: { cookie },
  });
  const other = listed
    .json()
    .sessions.find((entry: { current: boolean }) => !entry.current);
  assert.ok(other !== undefined);

  const revoked = await fixture.app.inject({
    method: "DELETE",
    url: `/api/sessions/${other.id}`,
    headers: { cookie },
  });
  assert.equal(revoked.statusCode, 204);

  const otherMe = await fixture.app.inject({
    method: "GET",
    url: "/api/me",
    headers: { cookie: otherCookie },
  });
  assert.equal(otherMe.statusCode, 401);
  assert.equal(otherMe.json().error.code, "unauthenticated");

  const me = await fixture.app.inject({
    method: "GET",
    url: "/api/me",
    headers: { cookie },
  });
  assert.equal(me.statusCode, 200);
});

test("revoking your own session clears the cookie", async (t) => {
  const fixture = await createFixture(t);
  await createAccount(fixture, { handle: "ada" });
  const cookie = await loginAs(fixture, "ada", TEST_PASSWORD);

  const listed = await fixture.app.inject({
    method: "GET",
    url: "/api/sessions",
    headers: { cookie },
  });
  const current = listed.json().sessions.find((entry: { current: boolean }) => entry.current);

  const response = await fixture.app.inject({
    method: "DELETE",
    url: `/api/sessions/${current.id}`,
    headers: { cookie },
  });
  assert.equal(response.statusCode, 204);
  const cleared = String(response.headers["set-cookie"]);
  assert.match(cleared, /^bt_session=;/);
  assert.match(cleared, /Expires=Thu, 01 Jan 1970/);

  const me = await fixture.app.inject({
    method: "GET",
    url: "/api/me",
    headers: { cookie },
  });
  assert.equal(me.statusCode, 401);
});

test("a session revoked or expired in the database never validates", async (t) => {
  const fixture = await createFixture(t);
  await createAccount(fixture, { handle: "ada" });

  const revokedCookie = await loginAs(fixture, "ada", TEST_PASSWORD);
  fixture.db.run(`UPDATE sessions SET revoked_at = 1 WHERE revoked_at IS NULL`);

  const revoked = await fixture.app.inject({
    method: "GET",
    url: "/api/me",
    headers: { cookie: revokedCookie },
  });
  assert.equal(revoked.statusCode, 401);

  const expiredCookie = await loginAs(fixture, "ada", TEST_PASSWORD);
  fixture.db.run(`UPDATE sessions SET expires_at = 1 WHERE revoked_at IS NULL`);

  const expired = await fixture.app.inject({
    method: "GET",
    url: "/api/me",
    headers: { cookie: expiredCookie },
  });
  assert.equal(expired.statusCode, 401);
});

test("revoking someone else's session is a 404, not a cross-account revoke", async (t) => {
  const fixture = await createFixture(t);
  await createAccount(fixture, { handle: "ada" });
  await createAccount(fixture, { handle: "grace" });

  const graceCookie = await loginAs(fixture, "grace", TEST_PASSWORD);
  const adaCookie = await loginAs(fixture, "ada", TEST_PASSWORD);

  const graceSessions = await fixture.app.inject({
    method: "GET",
    url: "/api/sessions",
    headers: { cookie: graceCookie },
  });
  const graceSessionId = graceSessions.json().sessions[0].id;

  const attempt = await fixture.app.inject({
    method: "DELETE",
    url: `/api/sessions/${graceSessionId}`,
    headers: { cookie: adaCookie },
  });
  assert.equal(attempt.statusCode, 404);

  const still = await fixture.app.inject({
    method: "GET",
    url: "/api/me",
    headers: { cookie: graceCookie },
  });
  assert.equal(still.statusCode, 200);
});

test("changing the password revokes every other session and keeps this one", async (t) => {
  const fixture = await createFixture(t);
  await createAccount(fixture, { handle: "ada" });

  const otherCookie = await loginAs(fixture, "ada", TEST_PASSWORD);
  const cookie = await loginAs(fixture, "ada", TEST_PASSWORD);

  const changed = await fixture.app.inject({
    method: "POST",
    url: "/api/me/password",
    headers: { cookie },
    payload: { currentPassword: TEST_PASSWORD, newPassword: "a brand new passphrase" },
  });
  assert.equal(changed.statusCode, 204);

  const other = await fixture.app.inject({
    method: "GET",
    url: "/api/me",
    headers: { cookie: otherCookie },
  });
  assert.equal(other.statusCode, 401);

  const stillMe = await fixture.app.inject({
    method: "GET",
    url: "/api/me",
    headers: { cookie },
  });
  assert.equal(stillMe.statusCode, 200);

  const oldPassword = await login(fixture, "ada", TEST_PASSWORD);
  assert.equal(oldPassword.statusCode, 401);
  assert.equal(sessionCookie(oldPassword), null);

  const newPassword = await login(fixture, "ada", "a brand new passphrase");
  assert.equal(newPassword.statusCode, 200);
});

test("changing the password with the wrong current password changes nothing", async (t) => {
  const fixture = await createFixture(t);
  await createAccount(fixture, { handle: "ada" });
  const cookie = await loginAs(fixture, "ada", TEST_PASSWORD);
  const otherCookie = await loginAs(fixture, "ada", TEST_PASSWORD);

  const response = await fixture.app.inject({
    method: "POST",
    url: "/api/me/password",
    headers: { cookie },
    payload: { currentPassword: "not the password", newPassword: "a brand new passphrase" },
  });
  assert.equal(response.statusCode, 400);
  assert.equal(response.json().error.code, "invalid_password");

  const other = await fixture.app.inject({
    method: "GET",
    url: "/api/me",
    headers: { cookie: otherCookie },
  });
  assert.equal(other.statusCode, 200);
  const oldLogin = await login(fixture, "ada", TEST_PASSWORD);
  assert.equal(oldLogin.statusCode, 200);
});

test("logout revokes the session it came from", async (t) => {
  const fixture = await createFixture(t);
  await createAccount(fixture, { handle: "ada" });
  const cookie = await loginAs(fixture, "ada", TEST_PASSWORD);

  const response = await fixture.app.inject({
    method: "POST",
    url: "/api/auth/logout",
    headers: { cookie },
  });
  assert.equal(response.statusCode, 204);
  assert.match(String(response.headers["set-cookie"]), /^bt_session=;/);

  const me = await fixture.app.inject({
    method: "GET",
    url: "/api/me",
    headers: { cookie },
  });
  assert.equal(me.statusCode, 401);
});
