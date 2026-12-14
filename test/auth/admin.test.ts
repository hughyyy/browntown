/**
 * Invite minting is an admin action (`FR-36`, `FR-1`): a member gets 403, an
 * anonymous caller 401, and the account an admin invite creates is not an admin.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { TEST_PASSWORD, createAccount, createFixture, loginAs } from "./support.js";

test("a member cannot mint an invite", async (t) => {
  const fixture = await createFixture(t);
  await createAccount(fixture, { handle: "ada" });
  const cookie = await loginAs(fixture, "ada");

  const response = await fixture.app.inject({
    method: "POST",
    url: "/api/invites",
    headers: { cookie },
  });
  assert.equal(response.statusCode, 403);
  assert.equal(response.json().error.code, "forbidden");

  const invites = fixture.db.all<{ code_hash: string }>(`SELECT code_hash FROM invites`);
  assert.equal(invites.length, 0);
});

test("an anonymous caller gets 401, not 403", async (t) => {
  const fixture = await createFixture(t);
  const response = await fixture.app.inject({ method: "POST", url: "/api/invites" });
  assert.equal(response.statusCode, 401);
  assert.equal(response.json().error.code, "unauthenticated");
});

test("an admin mints an invite and the account it creates is a member", async (t) => {
  const fixture = await createFixture(t);
  await createAccount(fixture, { handle: "root", isAdmin: true });
  const cookie = await loginAs(fixture, "root");

  const response = await fixture.app.inject({
    method: "POST",
    url: "/api/invites",
    headers: { cookie },
  });
  assert.equal(response.statusCode, 201);
  const { code, url } = response.json().invite;
  assert.match(url, /\/invite\/[A-Za-z0-9_-]{43}$/);

  const accepted = await fixture.app.inject({
    method: "POST",
    url: `/api/invites/${code}/accept`,
    payload: { handle: "newbie", password: TEST_PASSWORD },
  });
  assert.equal(accepted.statusCode, 200);
  assert.equal(accepted.json().user.isAdmin, false);

  const memberCookie = String(accepted.headers["set-cookie"]).split(";")[0];
  const denied = await fixture.app.inject({
    method: "POST",
    url: "/api/invites",
    headers: { cookie: memberCookie },
  });
  assert.equal(denied.statusCode, 403);
});

test("the admin flag is visible in /me", async (t) => {
  const fixture = await createFixture(t);
  await createAccount(fixture, { handle: "root", isAdmin: true });
  const cookie = await loginAs(fixture, "root");

  const me = await fixture.app.inject({ method: "GET", url: "/api/me", headers: { cookie } });
  assert.equal(me.statusCode, 200);
  assert.equal(me.json().user.isAdmin, true);
  assert.equal(me.json().user.handle, "root");
});
