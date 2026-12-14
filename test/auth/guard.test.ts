/**
 * `auth/guard.ts` — the Origin check on every non-GET request (`docs/02` §8) and
 * the order it runs in: CSRF refusal before authentication.
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  TEST_ORIGIN,
  TEST_PASSWORD,
  createAccount,
  createFixture,
  loginAs,
} from "./support.js";

test("a non-GET request from another origin is refused before auth", async (t) => {
  const fixture = await createFixture(t);
  await createAccount(fixture, { handle: "ada" });

  const login = await fixture.app.inject({
    method: "POST",
    url: "/api/auth/login",
    headers: { origin: "https://evil.example" },
    payload: { handle: "ada", password: TEST_PASSWORD },
  });
  assert.equal(login.statusCode, 403);
  assert.equal(login.json().error.code, "origin_mismatch");
  assert.equal(login.headers["set-cookie"], undefined);

  const anonymousInvite = await fixture.app.inject({
    method: "POST",
    url: "/api/invites",
    headers: { origin: "https://evil.example" },
  });
  assert.equal(anonymousInvite.statusCode, 403);
  assert.equal(anonymousInvite.json().error.code, "origin_mismatch");
});

test("the configured origin passes the guard", async (t) => {
  const fixture = await createFixture(t);
  await createAccount(fixture, { handle: "ada" });

  const sameOrigin = await fixture.app.inject({
    method: "POST",
    url: "/api/auth/login",
    headers: { origin: TEST_ORIGIN },
    payload: { handle: "ada", password: TEST_PASSWORD },
  });
  assert.equal(sameOrigin.statusCode, 200);

  const withSlash = await fixture.app.inject({
    method: "POST",
    url: "/api/auth/login",
    headers: { origin: `${TEST_ORIGIN}/` },
    payload: { handle: "ada", password: TEST_PASSWORD },
  });
  assert.equal(withSlash.statusCode, 200);
});

test("scheme, host and port must all match", async (t) => {
  const fixture = await createFixture(t);
  await createAccount(fixture, { handle: "ada" });

  for (const origin of [
    "http://chat.browntown.test",
    "https://chat.browntown.test:8443",
    "https://chat.browntown.test.evil.example",
    "null",
  ]) {
    const response = await fixture.app.inject({
      method: "POST",
      url: "/api/auth/login",
      headers: { origin },
      payload: { handle: "ada", password: TEST_PASSWORD },
    });
    assert.equal(response.statusCode, 403, `origin ${origin}`);
    assert.equal(response.json().error.code, "origin_mismatch");
  }
});

test("requests without an Origin header are allowed (curl, same-origin GET)", async (t) => {
  const fixture = await createFixture(t);
  await createAccount(fixture, { handle: "ada" });

  const response = await fixture.app.inject({
    method: "POST",
    url: "/api/auth/login",
    payload: { handle: "ada", password: TEST_PASSWORD },
  });
  assert.equal(response.statusCode, 200);
});

test("GET is exempt from the Origin check but still needs a session", async (t) => {
  const fixture = await createFixture(t);
  await createAccount(fixture, { handle: "ada" });
  const cookie = await loginAs(fixture, "ada");

  const anonymous = await fixture.app.inject({
    method: "GET",
    url: "/api/me",
    headers: { origin: "https://evil.example" },
  });
  assert.equal(anonymous.statusCode, 401);
  assert.equal(anonymous.json().error.code, "unauthenticated");

  const authenticated = await fixture.app.inject({
    method: "GET",
    url: "/api/me",
    headers: { origin: "https://evil.example", cookie },
  });
  assert.equal(authenticated.statusCode, 200);
});
