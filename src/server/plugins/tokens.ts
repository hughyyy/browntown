/**
 * Owner: TOKENS — `src/server/tokens/**`, `src/server/plugins/tokens.ts`
 * (wave 1 governance, `FR-61`…`FR-63`, `D-55`, `D-60`, `D-63`, `D-65`).
 *
 * Registered by `app.ts` with prefix `/api`. Routes:
 *
 *   GET   /tokens/me                      balance + today's ledger (newest first)
 *   GET   /tokens/user/:userId            public balance view; 404 unknown
 *   POST  /tokens/transfer                {toUserId, amount} → {from, to}
 *   GET   /admin/governance/settings      all six settings (admin)
 *   PATCH /admin/governance/settings      {key, value} → {settings} + audit row
 *
 * A 60 s sweep (started on ready, unref'd, cleared on close) writes each active
 * account's daily grant and logs `token.grant` only when a row was inserted.
 * Transfers run `ledger.transfer` inside one transaction and log `token.transfer`
 * after commit.
 */
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { caller, originGuard, requireAdmin, requireUser } from "../auth/guard.js";
import { AppError } from "../errors.js";
import { emitEvent } from "../observability/events.js";
import { transfer } from "../tokens/ledger.js";
import {
  balanceView,
  ledgerEntries,
  listGovernanceSettings,
  sweepDailyGrants,
  updateGovernanceSetting,
} from "../tokens/service.js";

/** Sweep cadence (`docs/07-governance-api.md`). */
export const GRANT_SWEEP_INTERVAL_MS = 60_000;

const userIdParams = z.object({ userId: z.coerce.number().int().positive() });

const transferBody = z.strictObject({
  toUserId: z.number().int().positive(),
  // Integer/positive validation lives in `ledger.transfer` so the route answers
  // `invalid_amount` rather than a generic schema validation error.
  amount: z.number(),
});

const settingBody = z.strictObject({
  key: z.string().min(1).max(64),
  value: z.number(),
});

const tokensPlugin: FastifyPluginAsync = async (app) => {
  app.addHook("onRequest", originGuard);

  app.get("/tokens/me", { preHandler: requireUser }, async (request) => {
    const current = caller(request);
    const now = Date.now();
    return {
      balance: balanceView(app.db, current.id, now),
      history: ledgerEntries(app.db, current.id, now),
    };
  });

  app.get("/tokens/user/:userId", { preHandler: requireUser }, async (request) => {
    const { userId } = userIdParams.parse(request.params);
    const account = app.db.get<{ id: number }>(
      `SELECT id FROM users WHERE id = ? AND is_active = 1`,
      userId,
    );
    if (account === undefined) throw new AppError("not_found", "No such user.", 404);
    return balanceView(app.db, userId, Date.now());
  });

  app.post("/tokens/transfer", { preHandler: requireUser }, async (request) => {
    const current = caller(request);
    const body = transferBody.parse(request.body);
    const now = Date.now();
    const result = app.db.transaction(() => {
      transfer(app.db, {
        fromUserId: current.id,
        toUserId: body.toUserId,
        amount: body.amount,
        now,
      });
      return {
        from: balanceView(app.db, current.id, now),
        to: balanceView(app.db, body.toUserId, now),
      };
    });
    emitEvent(app.log, "token.transfer", {
      fromUserId: current.id,
      toUserId: body.toUserId,
      amount: body.amount,
    });
    return result;
  });

  app.get("/admin/governance/settings", { preHandler: requireAdmin }, async () => ({
    settings: listGovernanceSettings(app.db),
  }));

  app.patch("/admin/governance/settings", { preHandler: requireAdmin }, async (request) => {
    const current = caller(request);
    const body = settingBody.parse(request.body);
    const settings = updateGovernanceSetting(app.db, {
      key: body.key,
      value: body.value,
      actorId: current.id,
      ip: request.ip === "" ? null : request.ip,
    });
    return { settings };
  });

  let sweepTimer: NodeJS.Timeout | undefined;
  const runSweep = (): void => {
    try {
      sweepDailyGrants(app.db, app.log, Date.now());
    } catch (error) {
      app.log.error({ err: error }, "daily grant sweep failed");
    }
  };

  app.addHook("onReady", async () => {
    runSweep();
    sweepTimer = setInterval(runSweep, GRANT_SWEEP_INTERVAL_MS);
    sweepTimer.unref();
  });

  app.addHook("onClose", async () => {
    if (sweepTimer !== undefined) {
      clearInterval(sweepTimer);
      sweepTimer = undefined;
    }
  });
};

export default tokensPlugin;
