/**
 * `POST /api/client-events`: session required, allowlist enforced, lengths
 * capped, and 60 reports per minute per user.
 */
import assert from "node:assert/strict";
import test from "node:test";
import type { LightMyRequestResponse } from "fastify";
import { eventsNamed, makeHarness, seedUser, type ObservabilityHarness } from "./helpers.js";

function report(
  harness: ObservabilityHarness,
  cookie: string,
  payload: Record<string, unknown>,
): Promise<LightMyRequestResponse> {
  return harness.app.inject({
    method: "POST",
    url: "/api/client-events",
    headers: { cookie, "content-type": "application/json" },
    payload,
  });
}

test("a client event needs a session", async (t) => {
  const harness = await makeHarness();
  t.after(() => harness.close());
  const response = await harness.app.inject({
    method: "POST",
    url: "/api/client-events",
    headers: { "content-type": "application/json" },
    payload: { event: "tts.failed" },
  });
  assert.equal(response.statusCode, 401);
});

test("an allowlisted event is logged as client.<event> with its short detail", async (t) => {
  const harness = await makeHarness();
  t.after(() => harness.close());
  const user = seedUser(harness, { handle: "ada" });

  const response = await report(harness, user.cookie, {
    event: "gif.search_failed",
    detail: "request_failed",
  });
  assert.equal(response.statusCode, 204);

  await new Promise((resolve) => setTimeout(resolve, 20));
  const line = eventsNamed("client.gif.search_failed").at(-1);
  assert.ok(line, "client event was not logged");
  assert.equal(line.userId, user.id);
  assert.equal(line.detail, "request_failed");
});

test("unknown names and free-form fields are refused", async (t) => {
  const harness = await makeHarness();
  t.after(() => harness.close());
  const user = seedUser(harness, { handle: "ada" });

  const unknown = await report(harness, user.cookie, { event: "auth.logout" });
  assert.equal(unknown.statusCode, 400);
  assert.equal(JSON.parse(unknown.body).error.code, "invalid_event");

  const extra = await report(harness, user.cookie, {
    event: "ui.error",
    message: "the reader's private text",
  });
  assert.equal(extra.statusCode, 400);
  assert.equal(JSON.parse(extra.body).error.code, "validation");

  const longEvent = await report(harness, user.cookie, { event: "x".repeat(41) });
  assert.equal(longEvent.statusCode, 400);

  const longDetail = await report(harness, user.cookie, {
    event: "ui.error",
    detail: "x".repeat(201),
  });
  assert.equal(longDetail.statusCode, 400);

  assert.deepEqual(eventsNamed("client.ui.error"), []);
});

test("the 61st report in a minute is rate limited", async (t) => {
  const harness = await makeHarness();
  t.after(() => harness.close());
  const user = seedUser(harness, { handle: "ada" });

  for (let index = 0; index < 60; index += 1) {
    const response = await report(harness, user.cookie, { event: "gif.search_ok" });
    assert.equal(response.statusCode, 204, `report ${index + 1} was refused`);
  }
  const throttled = await report(harness, user.cookie, { event: "gif.search_ok" });
  assert.equal(throttled.statusCode, 429);
  assert.equal(JSON.parse(throttled.body).error.code, "rate_limited");
});
