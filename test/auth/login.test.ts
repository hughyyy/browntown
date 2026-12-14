/**
 * `POST /auth/login`, the cookie it sets, and the rate limit that guards it.
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  TEST_ORIGIN,
  TEST_PASSWORD,
  createAccount,
  createFixture,
  login,
  sessionCookie,
  sessionSetCookie,
} from "./support.js";

test("a wrong password and an unknown handle answer the same 401", async (t) => {
  const fixture = await createFixture(t);
  await createAccount(fixture, { handle: "ada" });

  const wrongPassword = await login(fixture, "ada", "wrong horse battery");
  const unknownHandle = await login(fixture, "nobody_here", "wrong horse battery");

  assert.equal(wrongPassword.statusCode, 401);
  assert.equal(unknownHandle.statusCode, 401);
  assert.deepEqual(wrongPassword.json(), unknownHandle.json());
  assert.equal(wrongPassword.json().error.code, "invalid_credentials");
  assert.equal(sessionCookie(wrongPassword), null);
});

test("login sets an httpOnly SameSite=Lax cookie that authenticates /me", async (t) => {
  const fixture = await createFixture(t);
  await createAccount(fixture, { handle: "ada", displayName: "Ada Lovelace" });

  const response = await login(fixture, "ADA", TEST_PASSWORD);
  assert.equal(response.statusCode, 200);
  assert.equal(response.json().user.handle, "ada");
  assert.equal(response.json().user.displayName, "Ada Lovelace");

  const raw = sessionSetCookie(response);
  assert.match(raw, /HttpOnly/);
  assert.match(raw, /SameSite=Lax/);
  assert.match(raw, /Path=\//);
  const cookie = sessionCookie(response);
  assert.ok(cookie !== null);

  const me = await fixture.app.inject({
    method: "GET",
    url: "/api/me",
    headers: { cookie },
  });
  assert.equal(me.statusCode, 200);
  assert.equal(me.json().user.handle, "ada");
  assert.equal(me.json().user.isAdmin, false);
  assert.equal(me.json().user.preferences.transcriptMode, "on-play");
  assert.equal(me.json().user.preferences.themeMode, "system");
});

test("/me without a cookie is 401 unauthenticated", async (t) => {
  const fixture = await createFixture(t);
  const response = await fixture.app.inject({ method: "GET", url: "/api/me" });
  assert.equal(response.statusCode, 401);
  assert.equal(response.json().error.code, "unauthenticated");
});

test("a deactivated account cannot log in", async (t) => {
  const fixture = await createFixture(t);
  const account = await createAccount(fixture, { handle: "ada" });
  fixture.db.run(`UPDATE users SET is_active = 0 WHERE id = ?`, account.id);

  const response = await login(fixture, "ada", TEST_PASSWORD);
  assert.equal(response.statusCode, 401);
  assert.equal(response.json().error.code, "invalid_credentials");
});

test("ten failures from one handle and IP trip the login limit", async (t) => {
  const fixture = await createFixture(t);
  await createAccount(fixture, { handle: "ada" });

  const statuses: number[] = [];
  for (let attempt = 0; attempt < 11; attempt += 1) {
    const response = await login(fixture, "ada", "definitely not it");
    statuses.push(response.statusCode);
  }
  assert.deepEqual(statuses.slice(0, 10), Array.from({ length: 10 }, () => 401));
  assert.equal(statuses[10], 429);
});

test("the login limit is per handle, not per IP", async (t) => {
  const fixture = await createFixture(t);
  await createAccount(fixture, { handle: "ada" });
  await createAccount(fixture, { handle: "grace" });

  for (let attempt = 0; attempt < 10; attempt += 1) {
    await login(fixture, "ada", "definitely not it");
  }
  const limited = await login(fixture, "ada", "definitely not it");
  assert.equal(limited.statusCode, 429);
  assert.equal(limited.json().error.code, "rate_limited");

  const other = await login(fixture, "grace", TEST_PASSWORD);
  assert.equal(other.statusCode, 200);
  assert.ok(other.headers["set-cookie"] !== undefined);
});

test("login from the configured origin works", async (t) => {
  const fixture = await createFixture(t);
  await createAccount(fixture, { handle: "ada" });

  const response = await login(fixture, "ada", TEST_PASSWORD, { origin: TEST_ORIGIN });
  assert.equal(response.statusCode, 200);
});
