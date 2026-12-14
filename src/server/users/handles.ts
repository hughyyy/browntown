/**
 * Handle changes (`FR-43`, `D-38`).
 *
 * A handle is immutable except for this one path. Two brakes stop churn and
 * impersonation: a user may change their own handle once every 48 hours, and the
 * handle they leave behind stays reserved for them for 72 hours, so nobody can
 * snap it up before they decide to move back. Admins rename accounts without
 * either brake — that is the recovery path for a mistake or a bad name.
 *
 * The self-service write is one transaction: the `users` row, the reservation
 * for the name being given up, and the removal of the caller's own reservation
 * on the name being taken (a re-claim) move together.
 */
import type { Db } from "../db.js";
import { AppError } from "../errors.js";
import {
  createUserService,
  handleProblem,
  isUniqueViolation,
  normalizeHandle,
  type Account,
} from "./service.js";

export const HANDLE_COOLDOWN_MS = 48 * 60 * 60 * 1000;
export const HANDLE_RESERVATION_MS = 72 * 60 * 60 * 1000;

export type HandleChangeResult =
  | { changed: true; account: Account }
  /** The cooldown is still running; `retryAfter` is in whole seconds. */
  | { changed: false; retryAfter: number };

function handleTaken(handle: string): AppError {
  return new AppError("handle_taken", `@${handle} is already taken.`, 409);
}

function noSuchUser(): AppError {
  return new AppError("not_found", "No such user.", 404);
}

/**
 * The user changing their own handle. A deactivated account cannot, and a
 * handle somebody else holds — live, or reserved and unexpired — is a 409.
 * Reservations owned by the caller never block them.
 */
export function changeHandle(
  db: Db,
  input: { userId: number; handle: string; now?: number },
): HandleChangeResult {
  const at = input.now ?? Date.now();
  const users = createUserService(db, { now: () => at });
  const account = users.getAccount(input.userId);
  if (account === undefined || !account.isActive) throw noSuchUser();

  const handle = normalizeHandle(input.handle);
  const problem = handleProblem(handle);
  if (problem !== null) throw new AppError("invalid_handle", problem, 400);
  // Re-submitting the current handle is a no-op, not a change: no cooldown, no
  // reservation, and it cannot be "taken" by the person who already has it.
  if (handle === account.handle) return { changed: true, account };

  if (account.handleChangedAt !== null) {
    const retryAt = account.handleChangedAt + HANDLE_COOLDOWN_MS;
    if (at < retryAt) return { changed: false, retryAfter: Math.ceil((retryAt - at) / 1000) };
  }

  if (db.get(`SELECT 1 AS found FROM users WHERE handle = ?`, handle) !== undefined) {
    throw handleTaken(handle);
  }
  const reserved = db.get(
    `SELECT 1 AS found FROM handle_reservations
      WHERE handle = ? AND reserved_until > ? AND user_id <> ?`,
    handle,
    at,
    account.id,
  );
  if (reserved !== undefined) throw handleTaken(handle);

  const updated = db.transaction(() => {
    try {
      db.run(
        `UPDATE users SET handle = ?, handle_changed_at = ? WHERE id = ? AND is_active = 1`,
        handle,
        at,
        account.id,
      );
    } catch (error) {
      if (isUniqueViolation(error)) throw handleTaken(handle);
      throw error;
    }
    db.run(`DELETE FROM handle_reservations WHERE handle = ? AND user_id = ?`, handle, account.id);
    db.run(
      `INSERT INTO handle_reservations (handle, user_id, reserved_until)
       VALUES (?, ?, ?)
       ON CONFLICT(handle) DO UPDATE
         SET user_id = excluded.user_id, reserved_until = excluded.reserved_until`,
      account.handle,
      account.id,
      at + HANDLE_RESERVATION_MS,
    );
    return users.getAccount(account.id);
  });
  if (updated === undefined) throw noSuchUser();
  return { changed: true, account: updated };
}

/**
 * The admin override (`FR-36` recovery path): any account, any valid handle no
 * live account already holds. No cooldown and no reservation check; the target's
 * `handle_changed_at` is left alone so an admin rename does not start a timer.
 * Deactivated accounts keep their row, so their handles are held too.
 */
export function changeHandleAsAdmin(
  db: Db,
  input: { userId: number; handle: string; now?: number },
): Account {
  const at = input.now ?? Date.now();
  const users = createUserService(db, { now: () => at });
  const target = users.getAccount(input.userId);
  if (target === undefined) throw noSuchUser();

  const handle = normalizeHandle(input.handle);
  const problem = handleProblem(handle);
  if (problem !== null) throw new AppError("invalid_handle", problem, 400);
  if (handle === target.handle) return target;

  if (db.get(`SELECT 1 AS found FROM users WHERE handle = ?`, handle) !== undefined) {
    throw handleTaken(handle);
  }
  db.transaction(() => {
    try {
      db.run(`UPDATE users SET handle = ? WHERE id = ?`, handle, target.id);
    } catch (error) {
      if (isUniqueViolation(error)) throw handleTaken(handle);
      throw error;
    }
    // The handle is live again, so a reservation on it means nothing.
    db.run(`DELETE FROM handle_reservations WHERE handle = ?`, handle);
  });
  return users.getAccount(target.id) ?? target;
}
