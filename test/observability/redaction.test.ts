/**
 * The whole point of the line shape: a password that was typed at login, and a
 * credential handed to the helper, never appear in the console buffer.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { hashPassword } from "../../src/server/auth/password.js";
import { LOG_BUFFER_LIMIT, logBuffer } from "../../src/server/admin/log-buffer.js";
import { createUserService } from "../../src/server/users/service.js";
import { eventsNamed, makeHarness } from "./helpers.js";

test("login lines carry handle and reason, never the password", async (t) => {
  const harness = await makeHarness();
  t.after(() => harness.close());
  const password = "correct horse battery staple";
  const users = createUserService(harness.db);
  await users.create({ handle: "ada", passwordHash: await hashPassword(password) });

  const bad = await harness.app.inject({
    method: "POST",
    url: "/api/auth/login",
    headers: { "content-type": "application/json" },
    payload: { handle: "ada", password: "not-the-password-value" },
  });
  assert.equal(bad.statusCode, 401);

  const good = await harness.app.inject({
    method: "POST",
    url: "/api/auth/login",
    headers: { "content-type": "application/json" },
    payload: { handle: "ada", password },
  });
  assert.equal(good.statusCode, 200);

  await new Promise((resolve) => setTimeout(resolve, 20));
  const failed = eventsNamed("auth.login.failed").at(-1);
  assert.equal(failed?.handle, "ada");
  assert.equal(failed?.reason, "wrong_password");
  const succeeded = eventsNamed("auth.login.success").at(-1);
  assert.equal(succeeded?.handle, "ada");

  const buffered = JSON.stringify(logBuffer.recent(LOG_BUFFER_LIMIT));
  assert.equal(buffered.includes(password), false, "the real password reached the buffer");
  assert.equal(
    buffered.includes("not-the-password-value"),
    false,
    "the attempted password reached the buffer",
  );
});
