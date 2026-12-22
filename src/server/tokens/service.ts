/**
 * Token and governance-setting service (`FR-61`…`FR-63`, `D-55`, `D-60`,
 * `D-63`, `D-65`).
 *
 * Sits on top of the append-only ledger: balance views, today's history, the
 * daily-grant sweep and the admin-editable settings. `spend` and `transfer`
 * stay in `ledger.ts` because callers run them inside their own transaction.
 */
import type { TokenBalanceView, TokenLedgerEntry } from "../../shared/types.js";
import { appendAudit } from "../admin/audit.js";
import type { Db } from "../db.js";
import { AppError } from "../errors.js";
import { emitEvent, type EventLogger } from "../observability/events.js";
import {
  balance,
  ensureDailyGrant,
  governanceSetting,
  history,
  utcDay,
} from "./ledger.js";

/** Public balance view for one account; grants today's allowance on first read. */
export function balanceView(db: Db, userId: number, now: number): TokenBalanceView {
  return { userId, balance: balance(db, userId, now), day: utcDay(now) };
}

/** Today's ledger rows for a user, newest first, in the shared view shape. */
export function ledgerEntries(db: Db, userId: number, now: number): TokenLedgerEntry[] {
  return history(db, userId, now).map((row) => ({
    id: row.id,
    delta: row.delta,
    reason: row.reason,
    refType: row.refType,
    refId: row.refId,
    at: row.at,
  }));
}

/**
 * Writes the daily grant for every active account and emits `token.grant` only
 * for rows that did not exist before. Returns how many rows were inserted; safe
 * to call repeatedly (`idx_token_ledger_grant_day` is the backstop).
 */
export function sweepDailyGrants(
  db: Db,
  logger: EventLogger | undefined,
  now: number = Date.now(),
): number {
  const day = utcDay(now);
  const amount = governanceSetting(db, "daily_grant");
  const inserted = db.transaction(() => {
    const accounts = db.all<{ id: number }>(
      `SELECT id FROM users WHERE is_active = 1 ORDER BY id`,
    );
    const granted: number[] = [];
    for (const account of accounts) {
      const before = db.get<{ id: number }>(
        `SELECT id FROM token_ledger
          WHERE user_id = ? AND reason = 'daily_grant' AND ref_id = ?`,
        account.id,
        day,
      );
      ensureDailyGrant(db, account.id, now);
      const after = db.get<{ id: number }>(
        `SELECT id FROM token_ledger
          WHERE user_id = ? AND reason = 'daily_grant' AND ref_id = ?`,
        account.id,
        day,
      );
      if (before === undefined && after !== undefined) granted.push(account.id);
    }
    return granted;
  });

  for (const userId of inserted) {
    emitEvent(logger, "token.grant", { userId, amount, day });
  }
  return inserted.length;
}

/** Every governance setting the admin console can read and edit. */
export function listGovernanceSettings(db: Db): Record<string, number> {
  const settings: Record<string, number> = {};
  for (const row of db.all<{ key: string; value: number }>(
    `SELECT key, value FROM governance_settings ORDER BY key`,
  )) {
    settings[row.key] = row.value;
  }
  return settings;
}

export interface UpdateGovernanceSettingInput {
  key: string;
  value: number;
  actorId: number;
  ip: string | null;
  now?: number;
}

/**
 * Updates one existing setting and appends the admin audit row in the same
 * transaction (`D-60`, `NFR-16`). Unknown keys and non-integer/negative values
 * are refused with 400.
 */
export function updateGovernanceSetting(
  db: Db,
  input: UpdateGovernanceSettingInput,
): Record<string, number> {
  if (!Number.isSafeInteger(input.value) || input.value < 0) {
    throw new AppError("invalid_value", "Setting values must be whole numbers of 0 or more.", 400);
  }
  return db.transaction(() => {
    const existing = db.get<{ value: number }>(
      `SELECT value FROM governance_settings WHERE key = ?`,
      input.key,
    );
    if (existing === undefined) {
      throw new AppError("unknown_setting", `Unknown governance setting: ${input.key}`, 400);
    }
    const now = input.now ?? Date.now();
    db.run(
      `UPDATE governance_settings SET value = ?, updated_at = ? WHERE key = ?`,
      input.value,
      now,
      input.key,
    );
    appendAudit(db, {
      actorId: input.actorId,
      action: "governance.setting.update",
      target: `setting:${input.key}`,
      detail: JSON.stringify({
        key: input.key,
        previous: existing.value,
        value: input.value,
      }),
      ip: input.ip,
      now,
    });
    return listGovernanceSettings(db);
  });
}
