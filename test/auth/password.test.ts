/**
 * `auth/password.ts`: argon2id at the documented cost, policy boundaries, and
 * the refusal of a malformed stored hash instead of a crash.
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  hashPassword,
  passwordProblem,
  verifyPassword,
} from "../../src/server/auth/password.js";
import { AppError } from "../../src/server/errors.js";

test("hashes with argon2id m=19456,t=2,p=1 and verifies the password", async () => {
  const hash = await hashPassword("correct horse battery");
  assert.match(hash, /^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
  assert.equal(await verifyPassword(hash, "correct horse battery"), true);
  assert.equal(await verifyPassword(hash, "correct horse batterY"), false);
});

test("the policy is a length range and nothing else", () => {
  assert.equal(PASSWORD_MIN_LENGTH, 12);
  assert.equal(PASSWORD_MAX_LENGTH, 200);
  assert.notEqual(passwordProblem("a".repeat(PASSWORD_MIN_LENGTH - 1)), null);
  assert.equal(passwordProblem("a".repeat(PASSWORD_MIN_LENGTH)), null);
  assert.equal(passwordProblem("a".repeat(PASSWORD_MAX_LENGTH)), null);
  assert.notEqual(passwordProblem("a".repeat(PASSWORD_MAX_LENGTH + 1)), null);
  // No composition rules: twelve lowercase letters is a valid password.
  assert.equal(passwordProblem("alllowercase"), null);
});

test("hashPassword refuses a password outside the policy", async () => {
  await assert.rejects(hashPassword("too short"), (error: unknown) => {
    assert.ok(error instanceof AppError);
    assert.equal(error.code, "invalid_password");
    assert.equal(error.statusCode, 400);
    return true;
  });
  await assert.rejects(hashPassword("a".repeat(PASSWORD_MAX_LENGTH + 1)));
});

test("verifyPassword answers false for a malformed hash instead of throwing", async () => {
  assert.equal(await verifyPassword("not-a-hash", "correct horse battery"), false);
  assert.equal(await verifyPassword("", "correct horse battery"), false);
  assert.equal(await verifyPassword("$argon2id$v=19$bogus", "correct horse battery"), false);
});

test("an over-long supplied password never reaches argon2", async () => {
  const hash = await hashPassword("correct horse battery");
  assert.equal(await verifyPassword(hash, "x".repeat(PASSWORD_MAX_LENGTH + 1)), false);
});
