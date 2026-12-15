/**
 * `http.failure`: every >=400 answer is one line with the status, the route
 * pattern, the response's error code and the request id — and a 2xx GET adds
 * nothing.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { eventsNamed, makeHarness, seedUser } from "./helpers.js";

test("http.failure fires for 403, 404 and 429 with the response code", async (t) => {
  const harness = await makeHarness();
  t.after(() => harness.close());
  const member = seedUser(harness, { handle: "ada" });
  const admin = seedUser(harness, { handle: "root", isAdmin: true });

  const forbidden = await harness.app.inject({
    method: "PATCH",
    url: `/api/admin/users/${member.id}`,
    headers: { cookie: member.cookie, "content-type": "application/json" },
    payload: { isActive: false },
  });
  assert.equal(forbidden.statusCode, 403);

  const missing = await harness.app.inject({
    method: "GET",
    url: "/api/users/999999",
    headers: { cookie: member.cookie },
  });
  assert.equal(missing.statusCode, 404);

  const ok = await harness.app.inject({
    method: "GET",
    url: "/api/me",
    headers: { cookie: admin.cookie },
  });
  assert.equal(ok.statusCode, 200);

  let throttled = await harness.app.inject({
    method: "POST",
    url: "/api/auth/login",
    headers: { "content-type": "application/json" },
    payload: { handle: "nobody", password: "wrong password 123" },
  });
  for (let attempt = 1; attempt < 11; attempt += 1) {
    throttled = await harness.app.inject({
      method: "POST",
      url: "/api/auth/login",
      headers: { "content-type": "application/json" },
      payload: { handle: "nobody", password: "wrong password 123" },
    });
  }
  assert.equal(throttled.statusCode, 429);

  // `onResponse` runs after the response is written.
  await new Promise((resolve) => setTimeout(resolve, 25));

  const failures = eventsNamed("http.failure");
  for (const [status, code, route] of [
    [403, "forbidden", "/api/admin/users/:id"],
    [404, "not_found", "/api/users/:id"],
    [429, "rate_limited", "/api/auth/login"],
  ] as const) {
    const line = failures.find((entry) => entry.status === status && entry.code === code);
    assert.ok(line, `no http.failure for ${status} ${code}`);
    assert.equal(line.route, route);
    assert.equal(typeof line.requestId, "string");
    assert.notEqual(line.requestId, "");
  }
  assert.equal(
    failures.some((entry) => entry.route === "/api/me"),
    false,
    "a successful GET must not be reported",
  );
});
