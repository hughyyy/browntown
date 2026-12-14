/**
 * `FR-43` (`D-38`): handle changes with a 48-hour cooldown, a 72-hour
 * reservation on the name given up, and an admin override with neither brake.
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  HANDLE_COOLDOWN_MS,
  HANDLE_RESERVATION_MS,
  changeHandle,
} from "../../src/server/users/handles.js";
import { AppError } from "../../src/server/errors.js";
import {
  createAccount,
  createFixture,
  loginAs,
  type AuthFixture,
} from "./support.js";

const HOUR = 60 * 60 * 1000;

async function changeOwn(fixture: AuthFixture, cookie: string, handle: string) {
  return fixture.app.inject({
    method: "POST",
    url: "/api/me/handle",
    headers: { cookie },
    payload: { handle },
  });
}

function storedHandle(fixture: AuthFixture, id: number) {
  return fixture.db.get<{ handle: string; handle_changed_at: number | null }>(
    `SELECT handle, handle_changed_at FROM users WHERE id = ?`,
    id,
  );
}

test("a successful change reserves the old handle for the caller", async (t) => {
  const fixture = await createFixture(t);
  const ada = await createAccount(fixture, { handle: "ada" });
  const cookie = await loginAs(fixture, "ada");

  const before = Date.now();
  const response = await changeOwn(fixture, cookie, "ada_two");
  assert.equal(response.statusCode, 200);
  assert.equal(response.json().user.handle, "ada_two");

  const stored = storedHandle(fixture, ada.id);
  assert.equal(stored?.handle, "ada_two");
  assert.ok((stored?.handle_changed_at ?? 0) >= before);

  const reservation = fixture.db.get<{ user_id: number; reserved_until: number }>(
    `SELECT user_id, reserved_until FROM handle_reservations WHERE handle = 'ada'`,
  );
  assert.equal(reservation?.user_id, ada.id);
  assert.ok((reservation?.reserved_until ?? 0) >= before + HANDLE_RESERVATION_MS - 1000);
});

test("a second change inside 48 hours is a 429 with retryAfter", async (t) => {
  const fixture = await createFixture(t);
  await createAccount(fixture, { handle: "ada" });
  const cookie = await loginAs(fixture, "ada");

  assert.equal((await changeOwn(fixture, cookie, "ada_two")).statusCode, 200);
  const blocked = await changeOwn(fixture, cookie, "ada_three");

  assert.equal(blocked.statusCode, 429);
  assert.equal(blocked.json().error.code, "handle_cooldown");
  const retryAfter = blocked.json().error.retryAfter;
  assert.equal(typeof retryAfter, "number");
  assert.ok(retryAfter > 0 && retryAfter <= HANDLE_COOLDOWN_MS / 1000);
  assert.equal(blocked.headers["retry-after"], String(retryAfter));

  const me = await fixture.app.inject({ method: "GET", url: "/api/me", headers: { cookie } });
  assert.equal(me.json().user.handle, "ada_two");
});

test("a handle held by a live account is a 409", async (t) => {
  const fixture = await createFixture(t);
  const ada = await createAccount(fixture, { handle: "ada" });
  await createAccount(fixture, { handle: "grace" });
  const cookie = await loginAs(fixture, "ada");

  const response = await changeOwn(fixture, cookie, "grace");
  assert.equal(response.statusCode, 409);
  assert.equal(response.json().error.code, "handle_taken");
  assert.equal(storedHandle(fixture, ada.id)?.handle, "ada");
});

test("a reserved handle is a 409 for another user until it expires", async (t) => {
  const fixture = await createFixture(t);
  await createAccount(fixture, { handle: "ada" });
  const grace = await createAccount(fixture, { handle: "grace" });
  const adaCookie = await loginAs(fixture, "ada");
  const graceCookie = await loginAs(fixture, "grace");

  // "ada" becomes free, but only for ada, for 72 hours.
  assert.equal((await changeOwn(fixture, adaCookie, "ada_two")).statusCode, 200);
  const taken = await changeOwn(fixture, graceCookie, "ada");
  assert.equal(taken.statusCode, 409);
  assert.equal(taken.json().error.code, "handle_taken");

  fixture.db.run(`UPDATE handle_reservations SET reserved_until = 1 WHERE handle = 'ada'`);
  const freed = await changeOwn(fixture, graceCookie, "ada");
  assert.equal(freed.statusCode, 200);
  assert.equal(freed.json().user.handle, "ada");
  assert.equal(storedHandle(fixture, grace.id)?.handle, "ada");
});

test("re-submitting your own handle is a no-op, not a change", async (t) => {
  const fixture = await createFixture(t);
  const ada = await createAccount(fixture, { handle: "ada" });
  const cookie = await loginAs(fixture, "ada");

  const response = await changeOwn(fixture, cookie, "ada");
  assert.equal(response.statusCode, 200);
  assert.equal(response.json().user.handle, "ada");
  assert.equal(storedHandle(fixture, ada.id)?.handle_changed_at, null);

  // No cooldown was started, so a real change still works immediately.
  assert.equal((await changeOwn(fixture, cookie, "ada_two")).statusCode, 200);
});

test("an invalid handle is a 400 before any other rule is consulted", async (t) => {
  const fixture = await createFixture(t);
  await createAccount(fixture, { handle: "ada" });
  const cookie = await loginAs(fixture, "ada");

  const response = await changeOwn(fixture, cookie, "No Spaces Allowed");
  assert.equal(response.statusCode, 400);
  assert.equal(response.json().error.code, "invalid_handle");
});

test("an admin renames any account past the cooldown and the reservation", async (t) => {
  const fixture = await createFixture(t);
  await createAccount(fixture, { handle: "root", isAdmin: true });
  const ada = await createAccount(fixture, { handle: "ada" });
  await createAccount(fixture, { handle: "grace" });
  const rootCookie = await loginAs(fixture, "root");
  const adaCookie = await loginAs(fixture, "ada");
  const graceCookie = await loginAs(fixture, "grace");

  const rename = (id: number, handle: string) =>
    fixture.app.inject({
      method: "PATCH",
      url: `/api/admin/users/${id}/handle`,
      headers: { cookie: rootCookie },
      payload: { handle },
    });

  // "ada" is reserved and "grace" is on a cooldown — neither blocks an admin.
  assert.equal((await changeOwn(fixture, adaCookie, "ada_two")).statusCode, 200);
  fixture.db.run(`UPDATE users SET handle_changed_at = ? WHERE handle = 'grace'`, Date.now());

  const renamed = await rename(ada.id, "ada");
  assert.equal(renamed.statusCode, 200);
  assert.equal(renamed.json().user.handle, "ada");
  assert.equal(JSON.stringify(renamed.json().user).includes("password"), false);
  assert.equal(storedHandle(fixture, ada.id)?.handle, "ada");

  const reserved = fixture.db.get(`SELECT handle FROM handle_reservations WHERE handle = 'ada'`);
  assert.equal(reserved, undefined);

  // A live handle is still off limits.
  const collision = await rename(ada.id, "grace");
  assert.equal(collision.statusCode, 409);
  assert.equal(collision.json().error.code, "handle_taken");

  const missing = await rename(999, "whatever");
  assert.equal(missing.statusCode, 404);

  const member = await fixture.app.inject({
    method: "PATCH",
    url: `/api/admin/users/${ada.id}/handle`,
    headers: { cookie: graceCookie },
    payload: { handle: "nope_nope" },
  });
  assert.equal(member.statusCode, 403);
  assert.equal(member.json().error.code, "forbidden");
});

test("the clock decides the cooldown and the reservation (injected now)", async (t) => {
  const fixture = await createFixture(t);
  const ada = await createAccount(fixture, { handle: "ada" });
  const t0 = 1_000_000_000;

  const first = changeHandle(fixture.db, { userId: ada.id, handle: "ada_two", now: t0 });
  assert.equal(first.changed, true);

  const blocked = changeHandle(fixture.db, {
    userId: ada.id,
    handle: "ada_three",
    now: t0 + 47 * HOUR,
  });
  assert.deepEqual(blocked, { changed: false, retryAfter: 3600 });

  // Taking back your own reserved handle is allowed once the cooldown is over.
  const back = changeHandle(fixture.db, {
    userId: ada.id,
    handle: "ada",
    now: t0 + HANDLE_COOLDOWN_MS + 1,
  });
  assert.equal(back.changed, true);
  assert.equal(back.changed ? back.account.handle : "", "ada");
});

test("a reservation blocks another user only while it is unexpired", async (t) => {
  const fixture = await createFixture(t);
  const ada = await createAccount(fixture, { handle: "ada" });
  const grace = await createAccount(fixture, { handle: "grace" });
  const t0 = 2_000_000_000;

  assert.equal(changeHandle(fixture.db, { userId: ada.id, handle: "ada_two", now: t0 }).changed, true);

  const blocked = () =>
    changeHandle(fixture.db, { userId: grace.id, handle: "ada", now: t0 + HANDLE_RESERVATION_MS - 1 });
  assert.throws(blocked, (error: unknown) => {
    assert.ok(error instanceof AppError);
    assert.equal(error.code, "handle_taken");
    return true;
  });

  const freed = changeHandle(fixture.db, {
    userId: grace.id,
    handle: "ada",
    now: t0 + HANDLE_RESERVATION_MS,
  });
  assert.equal(freed.changed, true);
  assert.equal(freed.changed ? freed.account.handle : "", "ada");
});
