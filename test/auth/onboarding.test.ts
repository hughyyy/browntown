/**
 * `FR-42`: a new account reports `needsProfile` until the first-run step is
 * acknowledged, and the acknowledgement is idempotent.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createAccount, createFixture, loginAs } from "./support.js";

test("needsProfile is true until POST /me/onboarded acknowledges it", async (t) => {
  const fixture = await createFixture(t);
  const ada = await createAccount(fixture, { handle: "ada" });
  const cookie = await loginAs(fixture, "ada");

  const initial = await fixture.app.inject({ method: "GET", url: "/api/me", headers: { cookie } });
  assert.equal(initial.statusCode, 200);
  assert.equal(initial.json().user.needsProfile, true);

  const onboarded = await fixture.app.inject({
    method: "POST",
    url: "/api/me/onboarded",
    headers: { cookie },
  });
  assert.equal(onboarded.statusCode, 204);

  const after = await fixture.app.inject({ method: "GET", url: "/api/me", headers: { cookie } });
  assert.equal(after.json().user.needsProfile, false);

  const stamped = fixture.db.get<{ onboarded_at: number | null }>(
    `SELECT onboarded_at FROM users WHERE id = ?`,
    ada.id,
  );
  assert.equal(typeof stamped?.onboarded_at, "number");
});

test("a second acknowledgement leaves the original timestamp alone", async (t) => {
  const fixture = await createFixture(t);
  const ada = await createAccount(fixture, { handle: "ada" });
  const cookie = await loginAs(fixture, "ada");

  await fixture.app.inject({ method: "POST", url: "/api/me/onboarded", headers: { cookie } });
  const first = fixture.db.get<{ onboarded_at: number }>(
    `SELECT onboarded_at FROM users WHERE id = ?`,
    ada.id,
  );

  const again = await fixture.app.inject({
    method: "POST",
    url: "/api/me/onboarded",
    headers: { cookie },
  });
  assert.equal(again.statusCode, 204);
  const second = fixture.db.get<{ onboarded_at: number }>(
    `SELECT onboarded_at FROM users WHERE id = ?`,
    ada.id,
  );
  assert.equal(second?.onboarded_at, first?.onboarded_at);
});

test("onboarding needs a session and is independent per account", async (t) => {
  const fixture = await createFixture(t);
  await createAccount(fixture, { handle: "ada" });
  await createAccount(fixture, { handle: "grace" });
  const adaCookie = await loginAs(fixture, "ada");
  const graceCookie = await loginAs(fixture, "grace");

  const anonymous = await fixture.app.inject({ method: "POST", url: "/api/me/onboarded" });
  assert.equal(anonymous.statusCode, 401);

  await fixture.app.inject({ method: "POST", url: "/api/me/onboarded", headers: { cookie: adaCookie } });
  const ada = await fixture.app.inject({ method: "GET", url: "/api/me", headers: { cookie: adaCookie } });
  const grace = await fixture.app.inject({
    method: "GET",
    url: "/api/me",
    headers: { cookie: graceCookie },
  });
  assert.equal(ada.json().user.needsProfile, false);
  assert.equal(grace.json().user.needsProfile, true);
});
