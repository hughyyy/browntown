/**
 * Token ledger core (`FR-61`…`FR-63`, `D-55`, `D-56`, `D-65`).
 *
 * Append-only rows; the balance is derived as the sum of today's (UTC) deltas and
 * therefore resets to the daily grant at midnight without any counter to keep in
 * step. `spend` and `transfer` callers must run inside a `db.transaction` so the
 * money and the thing it pays for commit together (`NFR-17`).
 */
import type { Db } from "../db.js";
import { AppError } from "../errors.js";

export type LedgerReason =
  | "daily_grant"
  | "poll_create"
  | "action_propose"
  | "agent_invoke"
  | "pin"
  | "unpin"
  | "pin_swap"
  | "transfer_out"
  | "transfer_in"
  | "admin_adjust"
  | "game_stake"
  | "game_payout"
  | "game_refund";

export interface LedgerRow {
  id: number;
  userId: number;
  delta: number;
  reason: LedgerReason;
  refType: string | null;
  refId: string | null;
  at: number;
}

/** `YYYY-MM-DD` in UTC. */
export function utcDay(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

/** Epoch ms of 00:00:00.000 UTC of the day containing `now`. */
export function dayStart(now: number): number {
  return Date.parse(`${utcDay(now)}T00:00:00.000Z`);
}

/** A governance setting's integer value; throws when the key is unknown. */
export function governanceSetting(db: Db, key: string): number {
  const row = db.get<{ value: number }>(`SELECT value FROM governance_settings WHERE key = ?`, key);
  if (row === undefined) throw new AppError("setting_missing", `Unknown governance setting: ${key}`, 500);
  return row.value;
}

/** Writes the daily grant once per user per UTC day; safe to call repeatedly. */
export function ensureDailyGrant(db: Db, userId: number, now: number): void {
  const amount = governanceSetting(db, "daily_grant");
  db.run(
    `INSERT OR IGNORE INTO token_ledger (user_id, delta, reason, ref_type, ref_id, at)
     VALUES (?, ?, 'daily_grant', 'day', ?, ?)`,
    userId,
    amount,
    utcDay(now),
    now,
  );
}

/** Today's balance for a user (grants the daily allowance on first read). */
export function balance(db: Db, userId: number, now: number): number {
  ensureDailyGrant(db, userId, now);
  const row = db.get<{ total: number | null }>(
    `SELECT SUM(delta) AS total FROM token_ledger WHERE user_id = ? AND at >= ?`,
    userId,
    dayStart(now),
  );
  return row?.total ?? 0;
}

export interface SpendInput {
  userId: number;
  reason: LedgerReason;
  cost: number;
  refType?: string;
  refId?: string | number;
  now: number;
}

/**
 * Deducts `cost` tokens or throws `insufficient_tokens` (409). Must be called
 * inside the transaction that creates whatever the tokens pay for.
 */
export function spend(db: Db, input: SpendInput): number {
  if (!Number.isInteger(input.cost) || input.cost < 0) {
    throw new AppError("invalid_cost", "Cost must be a non-negative integer", 500);
  }
  const current = balance(db, input.userId, input.now);
  if (current < input.cost) {
    throw new AppError("insufficient_tokens", "Not enough tokens for this action", 409);
  }
  if (input.cost === 0) return current;
  db.run(
    `INSERT INTO token_ledger (user_id, delta, reason, ref_type, ref_id, at) VALUES (?, ?, ?, ?, ?, ?)`,
    input.userId,
    -input.cost,
    input.reason,
    input.refType ?? null,
    input.refId === undefined ? null : String(input.refId),
    input.now,
  );
  return current - input.cost;
}

export interface TransferInput {
  fromUserId: number;
  toUserId: number;
  amount: number;
  now: number;
}

/** Moves tokens between two person accounts inside one transaction (`D-63`, `D-65`). */
export function transfer(db: Db, input: TransferInput): void {
  if (!Number.isInteger(input.amount) || input.amount <= 0) {
    throw new AppError("invalid_amount", "Amount must be a positive whole number", 400);
  }
  if (input.fromUserId === input.toUserId) {
    throw new AppError("transfer_to_self", "You cannot send tokens to yourself", 409);
  }
  const recipient = db.get<{ kind: string; is_active: number }>(
    `SELECT kind, is_active FROM users WHERE id = ?`,
    input.toUserId,
  );
  if (recipient === undefined) throw new AppError("not_found", "Recipient not found", 404);
  if (recipient.kind !== "person" || recipient.is_active !== 1) {
    throw new AppError("recipient_not_person", "Tokens can only be sent to active person accounts", 409);
  }
  spend(db, { userId: input.fromUserId, reason: "transfer_out", cost: input.amount, refType: "user", refId: input.toUserId, now: input.now });
  ensureDailyGrant(db, input.toUserId, input.now);
  db.run(
    `INSERT INTO token_ledger (user_id, delta, reason, ref_type, ref_id, at) VALUES (?, ?, 'transfer_in', 'user', ?, ?)`,
    input.toUserId,
    input.amount,
    String(input.fromUserId),
    input.now,
  );
}

/** Today's ledger rows for a user, newest first. */
export function history(db: Db, userId: number, now: number): LedgerRow[] {
  ensureDailyGrant(db, userId, now);
  return db
    .all<{ id: number; user_id: number; delta: number; reason: LedgerReason; ref_type: string | null; ref_id: string | null; at: number }>(
      `SELECT id, user_id, delta, reason, ref_type, ref_id, at FROM token_ledger
       WHERE user_id = ? AND at >= ? ORDER BY id DESC`,
      userId,
      dayStart(now),
    )
    .map((r) => ({ id: r.id, userId: r.user_id, delta: r.delta, reason: r.reason, refType: r.ref_type, refId: r.ref_id, at: r.at }));
}
