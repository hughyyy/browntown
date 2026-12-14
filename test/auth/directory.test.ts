/**
 * `GET /users?q=` — the directory (`FR-8`): substring and prefix, ASCII
 * case-insensitive, wildcards escaped, capped at 20, members only.
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  createAccount,
  createDirectoryUser,
  createFixture,
  loginAs,
  type AuthFixture,
} from "./support.js";

async function directory(fixture: AuthFixture, cookie: string, query: string) {
  return fixture.app.inject({
    method: "GET",
    url: `/api/users?q=${encodeURIComponent(query)}`,
    headers: { cookie },
  });
}

test("search matches handles and display names, ignoring ASCII case", async (t) => {
  const fixture = await createFixture(t);
  await createAccount(fixture, { handle: "ada", displayName: "Ada Lovelace" });
  createDirectoryUser(fixture, "grace", "Grace Hopper");
  createDirectoryUser(fixture, "percent", "100% Ada");
  const cookie = await loginAs(fixture, "ada");

  const upper = await directory(fixture, cookie, "ADA");
  assert.equal(upper.statusCode, 200);
  const handles = upper.json().users.map((user: { handle: string }) => user.handle);
  assert.ok(handles.includes("ada"));
  assert.ok(handles.includes("percent"));

  const prefix = await directory(fixture, cookie, "grac");
  assert.deepEqual(
    prefix.json().users.map((user: { handle: string }) => user.handle),
    ["grace"],
  );

  const substring = await directory(fixture, cookie, "hopper");
  assert.deepEqual(
    substring.json().users.map((user: { handle: string }) => user.handle),
    ["grace"],
  );

  const none = await directory(fixture, cookie, "zzz");
  assert.deepEqual(none.json().users, []);
});

test("LIKE wildcards in the query match literally", async (t) => {
  const fixture = await createFixture(t);
  await createAccount(fixture, { handle: "ada", displayName: "Ada Lovelace" });
  createDirectoryUser(fixture, "grace", "Grace Hopper");
  createDirectoryUser(fixture, "percent", "100% Ada");
  const cookie = await loginAs(fixture, "ada");

  const percent = await directory(fixture, cookie, "%");
  assert.deepEqual(
    percent.json().users.map((user: { handle: string }) => user.handle),
    ["percent"],
  );

  const underscore = await directory(fixture, cookie, "_");
  assert.deepEqual(underscore.json().users, []);
});

test("an empty query browses the directory, capped at 20", async (t) => {
  const fixture = await createFixture(t);
  await createAccount(fixture, { handle: "ada", displayName: "Ada Lovelace" });
  for (let index = 0; index < 25; index += 1) {
    createDirectoryUser(fixture, `member${index}`, `Member ${index}`);
  }
  const cookie = await loginAs(fixture, "ada");

  const response = await fixture.app.inject({
    method: "GET",
    url: "/api/users",
    headers: { cookie },
  });
  assert.equal(response.statusCode, 200);
  assert.equal(response.json().users.length, 20);

  const many = await directory(fixture, cookie, "member");
  assert.equal(many.json().users.length, 20);
});

test("the directory hides deactivated accounts and needs a session", async (t) => {
  const fixture = await createFixture(t);
  const account = await createAccount(fixture, { handle: "ada" });
  createDirectoryUser(fixture, "gone", "Gone Person");
  fixture.db.run(`UPDATE users SET is_active = 0 WHERE handle = 'gone'`);
  const cookie = await loginAs(fixture, "ada");

  const response = await directory(fixture, cookie, "");
  const handles = response.json().users.map((user: { handle: string }) => user.handle);
  assert.ok(handles.includes("ada"));
  assert.ok(!handles.includes("gone"));

  const anonymous = await fixture.app.inject({ method: "GET", url: "/api/users?q=a" });
  assert.equal(anonymous.statusCode, 401);
  assert.equal(anonymous.json().error.code, "unauthenticated");

  assert.ok(account.id > 0);
});

test("a profile card carries no password field and 404s for a stranger", async (t) => {
  const fixture = await createFixture(t);
  await createAccount(fixture, { handle: "ada" });
  const grace = createDirectoryUser(fixture, "grace", "Grace Hopper");
  const cookie = await loginAs(fixture, "ada");

  const response = await fixture.app.inject({
    method: "GET",
    url: `/api/users/${grace.id}`,
    headers: { cookie },
  });
  assert.equal(response.statusCode, 200);
  const user = response.json().user;
  assert.equal(user.handle, "grace");
  assert.equal(user.displayName, "Grace Hopper");
  assert.equal(user.avatarUrl, null);
  assert.equal(user.presence, "offline");
  assert.equal(Object.hasOwn(user, "passwordHash"), false);

  const missing = await fixture.app.inject({
    method: "GET",
    url: "/api/users/9999",
    headers: { cookie },
  });
  assert.equal(missing.statusCode, 404);
  assert.equal(missing.json().error.code, "not_found");
});
