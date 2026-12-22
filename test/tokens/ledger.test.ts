/**
 * Token ledger core (`FR-61`…`FR-63`, `D-55`, `D-56`, `D-63`, `D-65`):
 * idempotent daily grant, UTC-day reset, spend refusal, atomic transfer and
 * rollback, agent recipient refusal, amount validation.
 */
import assert from "node:assert/strict";
import test from "node:test";
import type { TestContext } from "node:test";
import { openDatabase, type Db } from "../../src/server/db.js";
import { AppError } from "../../src/server/errors.js";
import {
  balance,
  ensureDailyGrant,
  history,
  spend,
  transfer,
  utcDay,
} from "../../src/server/tokens/ledger.js";
import { insertUser } from "./helpers.js";

function memoryDb(t: TestContext): Db {
  const db = openDatabase({ path: ":memory:" });
  t.after(() => db.close());
  return db;
}

function assertAppError(fn: () => unknown, code: string, statusCode: number): void {
  assert.throws(fn, (error: unknown) => {
    assert.ok(error instanceof AppError);
    assert.equal(error.code, code);
    assert.equal(error.statusCode, statusCode);
    return true;
  });
}

test("daily grant is idempotent and the balance resets on the next UTC day", (t) => {
  const db = memoryDb(t);
  const ada = insertUser(db, { handle: "ada" });
  const day1 = Date.parse("2026-12-22T10:00:00.000Z");

  ensureDailyGrant(db, ada, day1);
  ensureDailyGrant(db, ada, day1);
  assert.equal(balance(db, ada, day1), 50);
  assert.equal(
    db.get<{ n: number }>(
      `SELECT COUNT(*) AS n FROM token_ledger WHERE user_id = ? AND reason = 'daily_grant'`,
      ada,
    )?.n,
    1,
  );

  spend(db, { userId: ada, reason: "pin", cost: 12, now: day1 });
  assert.equal(balance(db, ada, day1), 38);
  const today = history(db, ada, day1);
  assert.deepEqual(
    today.map((row) => row.reason),
    ["pin", "daily_grant"],
  );
  assert.equal(today[0]?.delta, -12);
  assert.equal(today[1]?.delta, 50);

  const day2 = Date.parse("2026-12-23T00:00:00.000Z");
  assert.equal(utcDay(day2), "2026-12-23");
  assert.equal(balance(db, ada, day2), 50);
  assert.equal(balance(db, ada, day2), 50);
  assert.equal(
    db.get<{ n: number }>(
      `SELECT COUNT(*) AS n FROM token_ledger WHERE user_id = ? AND reason = 'daily_grant'`,
      ada,
    )?.n,
    2,
  );
  const nextDay = history(db, ada, day2);
  assert.equal(nextDay.length, 1);
  assert.equal(nextDay[0]?.delta, 50);
  assert.equal(nextDay[0]?.reason, "daily_grant");
  assert.equal(nextDay[0]?.refId, "2026-12-23");
  assert.equal(nextDay[0]?.refType, "day");
});

test("spend refuses insufficient_tokens and leaves the balance untouched", (t) => {
  const db = memoryDb(t);
  const ada = insertUser(db, { handle: "ada" });
  const now = Date.parse("2026-12-22T10:00:00.000Z");

  assert.equal(balance(db, ada, now), 50);
  assertAppError(
    () => spend(db, { userId: ada, reason: "poll_create", cost: 51, now }),
    "insufficient_tokens",
    409,
  );
  assert.equal(balance(db, ada, now), 50);
  assert.equal(
    db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM token_ledger WHERE user_id = ?`, ada)?.n,
    1,
  );

  assert.equal(spend(db, { userId: ada, reason: "pin", cost: 50, now }), 0);
  assertAppError(
    () => spend(db, { userId: ada, reason: "pin", cost: 1, now }),
    "insufficient_tokens",
    409,
  );
  assert.equal(balance(db, ada, now), 0);
});

test("transfer writes both rows atomically and rolls back fully", (t) => {
  const db = memoryDb(t);
  const ada = insertUser(db, { handle: "ada" });
  const bob = insertUser(db, { handle: "bob" });
  const now = Date.parse("2026-12-22T10:00:00.000Z");

  assert.equal(balance(db, ada, now), 50);
  assert.equal(balance(db, bob, now), 50);

  db.transaction(() => {
    transfer(db, { fromUserId: ada, toUserId: bob, amount: 15, now });
  });
  assert.equal(balance(db, ada, now), 35);
  assert.equal(balance(db, bob, now), 65);

  interface Row {
    user_id: number;
    delta: number;
    reason: string;
    ref_type: string | null;
    ref_id: string | null;
  }
  const transferRows = () =>
    db.all<Row>(
      `SELECT user_id, delta, reason, ref_type, ref_id FROM token_ledger
        WHERE reason LIKE 'transfer_%' ORDER BY id`,
    );
  assert.deepEqual(transferRows(), [
    {
      user_id: ada,
      delta: -15,
      reason: "transfer_out",
      ref_type: "user",
      ref_id: String(bob),
    },
    {
      user_id: bob,
      delta: 15,
      reason: "transfer_in",
      ref_type: "user",
      ref_id: String(ada),
    },
  ]);

  assert.throws(
    () =>
      db.transaction(() => {
        transfer(db, { fromUserId: ada, toUserId: bob, amount: 5, now });
        assert.equal(balance(db, ada, now), 30);
        assert.equal(balance(db, bob, now), 70);
        throw new Error("roll it back");
      }),
    /roll it back/,
  );
  assert.equal(balance(db, ada, now), 35);
  assert.equal(balance(db, bob, now), 65);
  assert.equal(transferRows().length, 2);
});

test("transfer refuses agents, bad amounts, self, unknown and overdraw", (t) => {
  const db = memoryDb(t);
  const ada = insertUser(db, { handle: "ada" });
  const bob = insertUser(db, { handle: "bob" });
  const bot = insertUser(db, { handle: "bot", kind: "agent" });
  const now = Date.parse("2026-12-22T10:00:00.000Z");

  assert.equal(balance(db, ada, now), 50);
  assertAppError(
    () => transfer(db, { fromUserId: ada, toUserId: bot, amount: 5, now }),
    "recipient_not_person",
    409,
  );
  assertAppError(
    () => transfer(db, { fromUserId: ada, toUserId: ada, amount: 5, now }),
    "transfer_to_self",
    409,
  );
  assertAppError(
    () => transfer(db, { fromUserId: ada, toUserId: 99999, amount: 5, now }),
    "not_found",
    404,
  );
  for (const amount of [0, -5, 1.5, Number.NaN]) {
    assertAppError(
      () => transfer(db, { fromUserId: ada, toUserId: bob, amount, now }),
      "invalid_amount",
      400,
    );
  }
  assertAppError(
    () => transfer(db, { fromUserId: ada, toUserId: bob, amount: 51, now }),
    "insufficient_tokens",
    409,
  );
  assert.equal(balance(db, ada, now), 50);
  assert.equal(
    db.get<{ n: number }>(
      `SELECT COUNT(*) AS n FROM token_ledger WHERE reason LIKE 'transfer_%'`,
    )?.n,
    0,
  );
});
