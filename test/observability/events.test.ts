/**
 * `observability/events.ts` in isolation: scalar-only fields, credentials
 * dropped, IPs masked, and one stable message per line.
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  emitEvent,
  isClientEvent,
  type EventLogger,
} from "../../src/server/observability/events.js";

function capture(): { logger: EventLogger; entries: Record<string, unknown>[]; messages: string[] } {
  const entries: Record<string, unknown>[] = [];
  const messages: string[] = [];
  const logger: EventLogger = {
    info(entry, message) {
      entries.push(entry);
      messages.push(message ?? "");
    },
  };
  return { logger, entries, messages };
}

test("a line carries the event name and scalar fields, and never a stored secret", () => {
  const { logger, entries, messages } = capture();
  emitEvent(logger, "auth.login.success", {
    handle: "ada",
    userId: 7,
    token: "tok_live_123456",
    password: "hunter2-hunter2",
    authorization: "Bearer abc",
    cookie: "bt_session=deadbeef",
  });

  assert.equal(entries.length, 1);
  const entry = entries[0] ?? {};
  assert.equal(entry.event, "auth.login.success");
  assert.equal(entry.handle, "ada");
  assert.equal(entry.userId, 7);
  for (const key of ["token", "password", "authorization", "cookie"]) {
    assert.equal(key in entry, false, `${key} must not be logged`);
  }
  const rendered = `${JSON.stringify(entry)} ${messages[0]}`;
  for (const secret of ["tok_live_123456", "hunter2-hunter2", "Bearer abc", "deadbeef"]) {
    assert.equal(rendered.includes(secret), false, `${secret} leaked`);
  }
  assert.match(messages[0] ?? "", /^auth\.login\.success handle="ada" userId=7$/);
});

test("an IP field is masked with the pairing style", () => {
  const { logger, entries } = capture();
  emitEvent(logger, "pairing.opened", { ip: "203.0.113.42", expiresAt: 1 });
  assert.equal(entries[0]?.ip, "203.0.113.x");
});

test("non-scalar, reserved and control-character fields are dropped or flattened", () => {
  const { logger, entries } = capture();
  emitEvent(logger, "message.sent", {
    // A caller bypassing the type would otherwise dump a body.
    body: ["secret text"] as unknown as string,
    level: "fatal",
    detail: "two\nlines",
  });
  const entry = entries[0] ?? {};
  assert.equal("body" in entry, false);
  assert.notEqual(entry.level, "fatal");
  assert.equal(entry.detail, "two lines");
});

test("an omitted logger is a no-op", () => {
  assert.doesNotThrow(() => emitEvent(undefined, "auth.logout", { userId: 1 }));
});

test("the client allowlist accepts known names only", () => {
  assert.equal(isClientEvent("gif.search_failed"), true);
  assert.equal(isClientEvent("ui.error"), true);
  assert.equal(isClientEvent("gif.free_form"), false);
  assert.equal(isClientEvent("AUTH.LOGIN"), false);
});
