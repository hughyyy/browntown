/**
 * QR device pairing (`D-35`, `FR-41`): open on the phone, approve on the
 * desktop, claim a normal session. The code lives two minutes and can be opened
 * by exactly one device.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { maskIp, PAIRING_TTL_MS } from "../../src/server/auth/pairing.js";
import {
  TEST_ORIGIN,
  createAccount,
  createFixture,
  loginAs,
  type AuthFixture,
} from "./support.js";

const IPHONE_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 " +
  "(KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";
const ANDROID_UA =
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36";

async function createPairing(fixture: AuthFixture, cookie: string) {
  return fixture.app.inject({ method: "POST", url: "/api/pairing", headers: { cookie } });
}

async function openPairing(fixture: AuthFixture, code: string, userAgent: string) {
  return fixture.app.inject({
    method: "POST",
    url: `/api/pairing/${code}/open`,
    headers: { "user-agent": userAgent },
  });
}

async function deviceStatus(fixture: AuthFixture, code: string, secret: string | null) {
  return fixture.app.inject({
    method: "GET",
    url: `/api/pairing/${code}/status`,
    headers: secret === null ? {} : { "x-pairing-secret": secret },
  });
}

async function decide(
  fixture: AuthFixture,
  code: string,
  cookie: string,
  decision: "approve" | "deny",
) {
  return fixture.app.inject({
    method: "POST",
    url: `/api/pairing/${code}/${decision}`,
    headers: { cookie },
  });
}

async function claim(fixture: AuthFixture, code: string, secret: string | null) {
  return fixture.app.inject({
    method: "POST",
    url: `/api/pairing/${code}/claim`,
    headers: secret === null ? {} : { "x-pairing-secret": secret },
  });
}

test("a code opened on a phone, approved, and claimed becomes a normal session", async (t) => {
  const fixture = await createFixture(t);
  await createAccount(fixture, { handle: "ada" });
  const desktop = await loginAs(fixture, "ada");

  const created = await createPairing(fixture, desktop);
  assert.equal(created.statusCode, 201);
  const { code, url, expiresAt } = created.json();
  assert.equal(url, `${TEST_ORIGIN}/pair/${code}`);
  assert.ok(expiresAt <= Date.now() + PAIRING_TTL_MS + 1000);

  const opened = await openPairing(fixture, code, IPHONE_UA);
  assert.equal(opened.statusCode, 200);
  const secret = opened.json().deviceSecret;
  assert.match(secret, /^[A-Za-z0-9_-]{43}$/);

  const view = await fixture.app.inject({
    method: "GET",
    url: `/api/pairing/${code}`,
    headers: { cookie: desktop },
  });
  assert.equal(view.statusCode, 200);
  assert.equal(view.json().status, "pending");
  assert.equal(view.json().requester.deviceLabel, "Safari on iPhone");
  assert.match(view.json().requester.ipMasked, /\.x$/);
  assert.equal(typeof view.json().requester.requestedAt, "number");

  assert.equal((await deviceStatus(fixture, code, secret)).json().status, "pending");

  const approved = await decide(fixture, code, desktop, "approve");
  assert.equal(approved.statusCode, 200);
  assert.equal(approved.json().status, "approved");
  assert.equal((await deviceStatus(fixture, code, secret)).json().status, "approved");

  const claimed = await claim(fixture, code, secret);
  assert.equal(claimed.statusCode, 200);
  assert.equal(claimed.json().user.handle, "ada");
  const rawCookie = String(claimed.headers["set-cookie"]);
  assert.match(rawCookie, /^bt_session=|bt_session=/);
  assert.match(rawCookie, /HttpOnly/);
  const phone = rawCookie.split(";")[0];

  const phoneMe = await fixture.app.inject({
    method: "GET",
    url: "/api/me",
    headers: { cookie: phone },
  });
  assert.equal(phoneMe.statusCode, 200);
  assert.equal(phoneMe.json().user.handle, "ada");

  // It is an ordinary session: listed against the account and revocable.
  const listed = await fixture.app.inject({
    method: "GET",
    url: "/api/sessions",
    headers: { cookie: desktop },
  });
  const paired = listed
    .json()
    .sessions.find((session: { device: string }) => session.device === "Safari on iPhone");
  assert.ok(paired !== undefined);
  assert.equal(paired.current, false);

  const revoked = await fixture.app.inject({
    method: "DELETE",
    url: `/api/sessions/${paired.id}`,
    headers: { cookie: desktop },
  });
  assert.equal(revoked.statusCode, 204);
  const afterRevoke = await fixture.app.inject({
    method: "GET",
    url: "/api/me",
    headers: { cookie: phone },
  });
  assert.equal(afterRevoke.statusCode, 401);

  assert.equal((await deviceStatus(fixture, code, secret)).json().status, "claimed");
});

test("an expired code cannot be opened, approved or claimed", async (t) => {
  const fixture = await createFixture(t);
  await createAccount(fixture, { handle: "ada" });
  const desktop = await loginAs(fixture, "ada");

  const fresh = await createPairing(fixture, desktop);
  const freshCode = fresh.json().code;
  fixture.db.run(`UPDATE pairing_requests SET expires_at = 1 WHERE user_id = 1`);
  const lateOpen = await openPairing(fixture, freshCode, IPHONE_UA);
  assert.equal(lateOpen.statusCode, 400);
  assert.equal(lateOpen.json().error.code, "pairing_expired");

  const created = await createPairing(fixture, desktop);
  const code = created.json().code;
  const opened = await openPairing(fixture, code, IPHONE_UA);
  const secret = opened.json().deviceSecret;
  fixture.db.run(`UPDATE pairing_requests SET expires_at = 1 WHERE status = 'pending'`);

  assert.equal((await deviceStatus(fixture, code, secret)).json().status, "expired");
  const view = await fixture.app.inject({
    method: "GET",
    url: `/api/pairing/${code}`,
    headers: { cookie: desktop },
  });
  assert.equal(view.json().status, "expired");

  const approved = await decide(fixture, code, desktop, "approve");
  assert.equal(approved.statusCode, 400);
  assert.equal(approved.json().error.code, "pairing_expired");

  const claimed = await claim(fixture, code, secret);
  assert.equal(claimed.statusCode, 400);
  assert.equal(claimed.json().error.code, "pairing_expired");
});

test("a second device cannot open a code that is already opened", async (t) => {
  const fixture = await createFixture(t);
  await createAccount(fixture, { handle: "ada" });
  const desktop = await loginAs(fixture, "ada");
  const code = (await createPairing(fixture, desktop)).json().code;

  const first = await openPairing(fixture, code, IPHONE_UA);
  assert.equal(first.statusCode, 200);
  const secret = first.json().deviceSecret;

  const second = await openPairing(fixture, code, ANDROID_UA);
  assert.equal(second.statusCode, 409);
  assert.equal(second.json().error.code, "pairing_conflict");

  const sameAgain = await openPairing(fixture, code, IPHONE_UA);
  assert.equal(sameAgain.statusCode, 409);

  // The first device's secret is still the one that works.
  assert.equal((await deviceStatus(fixture, code, secret)).json().status, "pending");
});

test("the device secret is required and checked", async (t) => {
  const fixture = await createFixture(t);
  await createAccount(fixture, { handle: "ada" });
  const desktop = await loginAs(fixture, "ada");
  const code = (await createPairing(fixture, desktop)).json().code;
  const secret = (await openPairing(fixture, code, IPHONE_UA)).json().deviceSecret;

  const missing = await deviceStatus(fixture, code, null);
  assert.equal(missing.statusCode, 401);
  assert.equal(missing.json().error.code, "invalid_pairing_secret");

  const wrong = await deviceStatus(fixture, code, "x".repeat(43));
  assert.equal(wrong.statusCode, 401);
  assert.equal(wrong.json().error.code, "invalid_pairing_secret");

  await decide(fixture, code, desktop, "approve");
  const noSecret = await claim(fixture, code, null);
  assert.equal(noSecret.statusCode, 401);
  const wrongSecret = await claim(fixture, code, "y".repeat(43));
  assert.equal(wrongSecret.statusCode, 401);

  // Nothing was consumed.
  assert.equal((await claim(fixture, code, secret)).statusCode, 200);
});

test("deny closes the pairing for good", async (t) => {
  const fixture = await createFixture(t);
  await createAccount(fixture, { handle: "ada" });
  const desktop = await loginAs(fixture, "ada");
  const code = (await createPairing(fixture, desktop)).json().code;
  const secret = (await openPairing(fixture, code, IPHONE_UA)).json().deviceSecret;

  const denied = await decide(fixture, code, desktop, "deny");
  assert.equal(denied.statusCode, 200);
  assert.equal(denied.json().status, "denied");
  assert.equal((await deviceStatus(fixture, code, secret)).json().status, "denied");

  const approveAgain = await decide(fixture, code, desktop, "approve");
  assert.equal(approveAgain.statusCode, 409);
  assert.equal(approveAgain.json().error.code, "pairing_conflict");

  const claimed = await claim(fixture, code, secret);
  assert.equal(claimed.statusCode, 409);
  assert.equal(claimed.json().error.code, "pairing_not_approved");
});

test("claiming twice is refused and the first session stays valid", async (t) => {
  const fixture = await createFixture(t);
  await createAccount(fixture, { handle: "ada" });
  const desktop = await loginAs(fixture, "ada");
  const code = (await createPairing(fixture, desktop)).json().code;
  const secret = (await openPairing(fixture, code, IPHONE_UA)).json().deviceSecret;
  await decide(fixture, code, desktop, "approve");

  const first = await claim(fixture, code, secret);
  assert.equal(first.statusCode, 200);
  const phone = String(first.headers["set-cookie"]).split(";")[0];

  const second = await claim(fixture, code, secret);
  assert.equal(second.statusCode, 409);
  assert.equal(second.json().error.code, "pairing_claimed");

  const me = await fixture.app.inject({ method: "GET", url: "/api/me", headers: { cookie: phone } });
  assert.equal(me.statusCode, 200);
});

test("claiming before approval is refused and does not consume the code", async (t) => {
  const fixture = await createFixture(t);
  await createAccount(fixture, { handle: "ada" });
  const desktop = await loginAs(fixture, "ada");
  const code = (await createPairing(fixture, desktop)).json().code;
  const secret = (await openPairing(fixture, code, IPHONE_UA)).json().deviceSecret;

  const early = await claim(fixture, code, secret);
  assert.equal(early.statusCode, 409);
  assert.equal(early.json().error.code, "pairing_not_approved");
  assert.equal((await deviceStatus(fixture, code, secret)).json().status, "pending");

  await decide(fixture, code, desktop, "approve");
  assert.equal((await claim(fixture, code, secret)).statusCode, 200);
});

test("a new code replaces the live one, and five codes per hour is the cap", async (t) => {
  const fixture = await createFixture(t);
  await createAccount(fixture, { handle: "ada" });
  const desktop = await loginAs(fixture, "ada");

  const view = async (code: string) => {
    const response = await fixture.app.inject({
      method: "GET",
      url: `/api/pairing/${code}`,
      headers: { cookie: desktop },
    });
    assert.equal(response.statusCode, 200);
    return response.json().status as string;
  };

  const firstCode = (await createPairing(fixture, desktop)).json().code;
  const secondCode = (await createPairing(fixture, desktop)).json().code;
  assert.equal(await view(firstCode), "denied");
  assert.equal(await view(secondCode), "pending");

  let lastCode = secondCode;
  for (let index = 0; index < 3; index += 1) {
    const created = await createPairing(fixture, desktop);
    assert.equal(created.statusCode, 201);
    lastCode = created.json().code;
  }
  assert.equal(await view(secondCode), "denied");

  const limited = await createPairing(fixture, desktop);
  assert.equal(limited.statusCode, 429);
  assert.equal(limited.json().error.code, "rate_limited");

  // The refusal did not invalidate the code that was already live.
  assert.equal(await view(lastCode), "pending");
});

test("pairing requests belong to the account that minted them", async (t) => {
  const fixture = await createFixture(t);
  await createAccount(fixture, { handle: "ada" });
  await createAccount(fixture, { handle: "grace" });
  const desktop = await loginAs(fixture, "ada");
  const stranger = await loginAs(fixture, "grace");
  const code = (await createPairing(fixture, desktop)).json().code;

  for (const url of [`/api/pairing/${code}`, `/api/pairing/${code}/approve`, `/api/pairing/${code}/deny`]) {
    const method = url.endsWith(`/${code}`) ? "GET" : "POST";
    const response = await fixture.app.inject({ method, url, headers: { cookie: stranger } });
    assert.equal(response.statusCode, 404, url);
  }
  const anonymous = await createPairing(fixture, "");
  assert.equal(anonymous.statusCode, 401);
});

test("maskIp keeps the network and hides the host", () => {
  assert.equal(maskIp("203.0.113.9"), "203.0.113.x");
  assert.equal(maskIp("::ffff:203.0.113.9"), "203.0.113.x");
  assert.equal(maskIp("2001:db8:1:2:3:4:5:6"), "2001:db8:1:2::");
  assert.equal(maskIp("2001:db8:85a3::8a2e:370:7334"), "2001:db8:85a3::");
  assert.equal(maskIp("::1"), "::");
  assert.equal(maskIp(""), null);
  assert.equal(maskIp(null), null);
});
