/**
 * Daily-grant sweep (`docs/07-governance-api.md`): every active account gets
 * one grant per day and `token.grant` is emitted only for rows actually
 * inserted.
 */
import assert from "node:assert/strict";
import test from "node:test";
import type { TestContext } from "node:test";
import { openDatabase, type Db } from "../../src/server/db.js";
import type { EventLogger } from "../../src/server/observability/events.js";
import { ensureDailyGrant } from "../../src/server/tokens/ledger.js";
import { sweepDailyGrants } from "../../src/server/tokens/service.js";
import { insertUser } from "./helpers.js";

interface RecordedLine {
  entry: Record<string, unknown>;
  message: string | undefined;
}

class CaptureLogger implements EventLogger {
  readonly lines: RecordedLine[] = [];

  info(entry: Record<string, unknown>, message?: string): void {
    this.lines.push({ entry, message });
  }
}

function memoryDb(t: TestContext): Db {
  const db = openDatabase({ path: ":memory:" });
  t.after(() => db.close());
  return db;
}

test("sweep grants active accounts once and emits token.grant only on insert", (t) => {
  const db = memoryDb(t);
  const now = Date.parse("2026-12-22T10:00:00.000Z");
  const ada = insertUser(db, { handle: "ada" });
  const bob = insertUser(db, { handle: "bob" });
  const gone = insertUser(db, { handle: "gone", isActive: false });

  // Ada already has today's row (for example from a lazy balance read).
  ensureDailyGrant(db, ada, now);

  const logger = new CaptureLogger();
  assert.equal(sweepDailyGrants(db, logger, now), 1);
  const grants = logger.lines.filter((line) => line.entry.event === "token.grant");
  assert.equal(grants.length, 1);
  assert.equal(grants[0]?.entry.userId, bob);
  assert.equal(grants[0]?.entry.amount, 50);
  assert.equal(grants[0]?.entry.day, "2026-12-22");

  // Second sweep inserts nothing and logs nothing.
  assert.equal(sweepDailyGrants(db, logger, now), 0);
  assert.equal(
    logger.lines.filter((line) => line.entry.event === "token.grant").length,
    1,
  );

  assert.equal(
    db.get<{ n: number }>(
      `SELECT COUNT(*) AS n FROM token_ledger WHERE user_id = ? AND reason = 'daily_grant'`,
      ada,
    )?.n,
    1,
  );
  assert.equal(
    db.get<{ n: number }>(
      `SELECT COUNT(*) AS n FROM token_ledger WHERE user_id = ? AND reason = 'daily_grant'`,
      bob,
    )?.n,
    1,
  );
  assert.equal(
    db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM token_ledger WHERE user_id = ?`, gone)?.n,
    0,
  );
});
