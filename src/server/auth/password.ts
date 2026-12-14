/**
 * Password policy and hashing (`D-22`, `docs/02-architecture.md` §8).
 *
 * argon2id at m=19456 KiB, t=2, p=1 — the OWASP baseline. Length is the only
 * rule: no composition requirements (`D-22`). `verify` compares the encoded
 * digest in constant time; `verifyDecoy` spends the same work for an unknown
 * handle so login timing does not reveal which accounts exist.
 */
import { argon2id, hash, verify } from "argon2";
import { randomBytes } from "node:crypto";
import { AppError } from "../errors.js";

export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 200;

const ARGON2_OPTIONS = {
  type: argon2id,
  memoryCost: 19456,
  timeCost: 2,
  parallelism: 1,
} as const;

/** Human-readable reason the password is unusable, or null when it is fine. */
export function passwordProblem(password: string): string | null {
  if (password.length < PASSWORD_MIN_LENGTH) {
    return `Passwords need at least ${PASSWORD_MIN_LENGTH} characters.`;
  }
  if (password.length > PASSWORD_MAX_LENGTH) {
    return `Passwords can be at most ${PASSWORD_MAX_LENGTH} characters.`;
  }
  return null;
}

/** Hashes a password, refusing one that breaks the policy. */
export async function hashPassword(password: string): Promise<string> {
  const problem = passwordProblem(password);
  if (problem !== null) throw new AppError("invalid_password", problem, 400);
  return hash(password, ARGON2_OPTIONS);
}

/** Never throws: a malformed stored hash simply fails to verify. */
export async function verifyPassword(storedHash: string, password: string): Promise<boolean> {
  if (password.length === 0 || password.length > PASSWORD_MAX_LENGTH) return false;
  try {
    return await verify(storedHash, password);
  } catch {
    return false;
  }
}

let decoyHash: string | null = null;

/**
 * Burns one argon2 verification for a handle that does not exist, so a failed
 * login costs the same either way. The decoy hash is per process and random.
 */
export async function verifyDecoy(password: string): Promise<void> {
  if (decoyHash === null) {
    decoyHash = await hash(`decoy:${randomBytes(32).toString("hex")}`, ARGON2_OPTIONS);
  }
  await verifyPassword(decoyHash, password);
}
