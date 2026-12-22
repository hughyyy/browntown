import assert from "node:assert/strict";
import test from "node:test";
import { sweepAbandoned } from "../../src/server/miniapps/service.js";
import {
  api,
  connect,
  createGameApp,
  createGroup,
  ledgerFor,
  makeHarness,
  seedUser,
  type MiniHarness,
  type SeededUser,
} from "./helpers.js";

async function setup(
  overrides: Parameters<typeof createGameApp>[2] = {},
): Promise<{
  harness: MiniHarness;
  admin: SeededUser;
  alice: SeededUser;
  bob: SeededUser;
  carol: SeededUser;
  appId: string;
  groupId: number;
}> {
  const harness = await makeHarness();
  const admin = seedUser(harness, { handle: "admin", isAdmin: true });
  const alice = seedUser(harness, { handle: "alice" });
  const bob = seedUser(harness, { handle: "bob" });
  const carol = seedUser(harness, { handle: "carol" });
  const app = await createGameApp(harness, admin, overrides);
  const groupId = await createGroup(harness, alice, "Table", [bob.id, carol.id]);
  return { harness, admin, alice, bob, carol, appId: app.id, groupId };
}

async function openSession(
  harness: MiniHarness,
  user: SeededUser,
  appId: string,
  conversationId: number,
): Promise<number> {
  const response = await api(harness, user, "POST", `/api/miniapps/${appId}/sessions`, {
    conversationId,
  });
  assert.equal(response.statusCode, 201, response.body);
  return response.json<{ session: { id: number } }>().session.id;
}

test("stake accumulates up to maxStake, enforces the daily cap and insufficient tokens", async (t) => {
  const ctx = await setup({ id: "stake-app", maxStake: 20 });
  const { harness, alice, bob, appId, groupId } = ctx;
  t.after(() => harness.close());
  const sessionId = await openSession(harness, alice, appId, groupId);

  // Not joined yet.
  const notJoined = await api(harness, bob, "POST", `/api/miniapps/sessions/${sessionId}/stake`, {
    amount: 5,
  });
  assert.equal(notJoined.statusCode, 403, notJoined.body);
  assert.equal(notJoined.json<{ error: { code: string } }>().error.code, "not_in_session");

  // Invalid amounts.
  for (const amount of [0, -1, 1.5]) {
    const response = await api(harness, alice, "POST", `/api/miniapps/sessions/${sessionId}/stake`, {
      amount,
    });
    assert.equal(response.statusCode, 400, response.body);
    assert.equal(response.json<{ error: { code: string } }>().error.code, "invalid_amount");
  }

  // Repeated stakes accumulate.
  const first = await api(harness, alice, "POST", `/api/miniapps/sessions/${sessionId}/stake`, {
    amount: 5,
  });
  assert.equal(first.statusCode, 200, first.body);
  assert.deepEqual(first.json(), { staked: 5, balance: 45, pot: 5 });
  const second = await api(harness, alice, "POST", `/api/miniapps/sessions/${sessionId}/stake`, {
    amount: 5,
  });
  assert.equal(second.statusCode, 200, second.body);
  assert.deepEqual(second.json(), { staked: 10, balance: 40, pot: 10 });

  // Over the per-player session maxStake.
  const over = await api(harness, alice, "POST", `/api/miniapps/sessions/${sessionId}/stake`, {
    amount: 11,
  });
  assert.equal(over.statusCode, 409, over.body);
  assert.equal(over.json<{ error: { code: string } }>().error.code, "stake_limit");
  assert.equal(harness.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM game_stakes`)?.n, 2);

  // Bob joins and stakes the rest.
  await api(harness, bob, "POST", `/api/miniapps/sessions/${sessionId}/join`);
  const bobStake = await api(harness, bob, "POST", `/api/miniapps/sessions/${sessionId}/stake`, {
    amount: 20,
  });
  assert.equal(bobStake.statusCode, 200, bobStake.body);
  assert.deepEqual(bobStake.json(), { staked: 20, balance: 30, pot: 30 });

  // Ledger shows game_stake rows with the session reference.
  const aliceLedger = ledgerFor(harness, alice.id).filter((row) => row.reason === "game_stake");
  assert.deepEqual(
    aliceLedger.map((row) => row.delta),
    [-5, -5],
  );
  assert.equal(aliceLedger[0]?.refType, "game_session");
  assert.equal(aliceLedger[0]?.refId, String(sessionId));

  // Daily cap (set to 10 here): alice already staked 10 today.
  harness.db.run(`UPDATE governance_settings SET value = 10 WHERE key = 'game_daily_stake_cap'`);
  const nextDayCap = await api(harness, alice, "POST", `/api/miniapps/sessions/${sessionId}/stake`, {
    amount: 1,
  });
  assert.equal(nextDayCap.statusCode, 409, nextDayCap.body);
  assert.equal(nextDayCap.json<{ error: { code: string } }>().error.code, "stake_limit");

  // Daily cap applies across sessions.
  const secondSession = await openSession(harness, alice, appId, groupId);
  const acrossSessions = await api(
    harness,
    alice,
    "POST",
    `/api/miniapps/sessions/${secondSession}/stake`,
    { amount: 1 },
  );
  assert.equal(acrossSessions.statusCode, 409, acrossSessions.body);

  // Insufficient balance is refused with the ledger code.
  harness.db.run(`UPDATE governance_settings SET value = 100 WHERE key = 'game_daily_stake_cap'`);
  harness.db.run(`UPDATE governance_settings SET value = 5 WHERE key = 'daily_grant'`);
  const broke = seedUser(harness, { handle: "broke" });
  const group2 = await createGroup(harness, broke, "Broke table", []);
  const brokeSession = await openSession(harness, broke, appId, group2);
  assert.equal(
    (await api(harness, broke, "POST", `/api/miniapps/sessions/${brokeSession}/stake`, { amount: 5 })).statusCode,
    200,
  );
  const brokeSession2 = await openSession(harness, broke, appId, group2);
  const insufficient = await api(
    harness,
    broke,
    "POST",
    `/api/miniapps/sessions/${brokeSession2}/stake`,
    { amount: 1 },
  );
  assert.equal(insufficient.statusCode, 409, insufficient.body);
  assert.equal(insufficient.json<{ error: { code: string } }>().error.code, "insufficient_tokens");

  // Stake permission is re-checked server-side.
  const noStake = await createGameApp(harness, ctx.admin, {
    id: "no-stake",
    permissions: ["members", "settle"],
  });
  const noStakeSession = await openSession(harness, alice, noStake.id, groupId);
  const denied = await api(harness, alice, "POST", `/api/miniapps/sessions/${noStakeSession}/stake`, {
    amount: 1,
  });
  assert.equal(denied.statusCode, 403, denied.body);
  assert.equal(denied.json<{ error: { code: string } }>().error.code, "forbidden");
});

test("settle enforces owner, one shot, payee membership, integer bounds and ledger payouts", async (t) => {
  const ctx = await setup({ id: "settle-app", maxStake: 20 });
  const { harness, alice, bob, carol, appId, groupId } = ctx;
  t.after(() => harness.close());
  const sessionId = await openSession(harness, alice, appId, groupId);
  await api(harness, bob, "POST", `/api/miniapps/sessions/${sessionId}/join`);
  await api(harness, alice, "POST", `/api/miniapps/sessions/${sessionId}/stake`, { amount: 10 });
  await api(harness, bob, "POST", `/api/miniapps/sessions/${sessionId}/stake`, { amount: 10 });

  const nonOwner = await api(harness, bob, "POST", `/api/miniapps/sessions/${sessionId}/settle`, {
    payouts: [{ userId: bob.id, amount: 20 }],
  });
  assert.equal(nonOwner.statusCode, 403, nonOwner.body);
  assert.equal(nonOwner.json<{ error: { code: string } }>().error.code, "not_owner");

  const invalidCases: unknown[] = [
    [{ userId: alice.id, amount: -1 }],
    [{ userId: alice.id, amount: 1.5 }],
    [{ userId: carol.id, amount: 1 }],
    [{ userId: alice.id, amount: 1 }, { userId: alice.id, amount: 1 }],
    [{ userId: alice.id, amount: 1, extra: true }],
    "not-an-array",
  ];
  for (const payouts of invalidCases) {
    const response = await api(harness, alice, "POST", `/api/miniapps/sessions/${sessionId}/settle`, {
      payouts,
    });
    assert.equal(response.statusCode, 400, response.body);
    assert.equal(response.json<{ error: { code: string } }>().error.code, "invalid_payout");
  }

  const tooMuch = await api(harness, alice, "POST", `/api/miniapps/sessions/${sessionId}/settle`, {
    payouts: [{ userId: bob.id, amount: 21 }],
  });
  assert.equal(tooMuch.statusCode, 409, tooMuch.body);
  assert.equal(tooMuch.json<{ error: { code: string } }>().error.code, "payout_exceeds_pot");

  const settled = await api(harness, alice, "POST", `/api/miniapps/sessions/${sessionId}/settle`, {
    payouts: [
      { userId: bob.id, amount: 15 },
      { userId: alice.id, amount: 5 },
    ],
  });
  assert.equal(settled.statusCode, 200, settled.body);
  const session = settled.json<{
    session: { status: string; minted: number; payouts: { userId: number; amount: number }[]; settledAt: number | null };
  }>().session;
  assert.equal(session.status, "settled");
  assert.equal(session.minted, 0);
  assert.deepEqual(session.payouts, [
    { userId: bob.id, amount: 15 },
    { userId: alice.id, amount: 5 },
  ]);
  assert.equal(typeof session.settledAt, "number");

  const bobPayouts = ledgerFor(harness, bob.id).filter((row) => row.reason === "game_payout");
  assert.deepEqual(bobPayouts.map((row) => ({ delta: row.delta, refId: row.refId })), [
    { delta: 15, refId: String(sessionId) },
  ]);
  const alicePayouts = ledgerFor(harness, alice.id).filter((row) => row.reason === "game_payout");
  assert.deepEqual(alicePayouts.map((row) => row.delta), [5]);

  const adminSessions = await api(harness, ctx.admin, "GET", "/api/admin/miniapps/sessions?limit=10");
  assert.equal(adminSessions.statusCode, 200, adminSessions.body);
  const adminView = adminSessions
    .json<{ sessions: { id: number; status: string; payouts: unknown; minted: number; appName: string }[] }>()
    .sessions.find((entry) => entry.id === sessionId);
  assert.equal(adminView?.status, "settled");
  assert.equal(adminView?.appName, "Test App");
  assert.deepEqual(adminView?.payouts, [
    { userId: bob.id, amount: 15 },
    { userId: alice.id, amount: 5 },
  ]);

  const again = await api(harness, alice, "POST", `/api/miniapps/sessions/${sessionId}/settle`, {
    payouts: [{ userId: alice.id, amount: 1 }],
  });
  assert.equal(again.statusCode, 409, again.body);
  assert.equal(again.json<{ error: { code: string } }>().error.code, "already_settled");
  assert.equal(
    ledgerFor(harness, alice.id).filter((row) => row.reason === "game_payout").length,
    1,
  );

  // Remainder stays uncredited (pot 20, paid 12).
  const second = await openSession(harness, alice, appId, groupId);
  await api(harness, bob, "POST", `/api/miniapps/sessions/${second}/join`);
  await api(harness, alice, "POST", `/api/miniapps/sessions/${second}/stake`, { amount: 10 });
  await api(harness, bob, "POST", `/api/miniapps/sessions/${second}/stake`, { amount: 10 });
  const settledSecond = await api(harness, alice, "POST", `/api/miniapps/sessions/${second}/settle`, {
    payouts: [{ userId: bob.id, amount: 12 }],
  });
  assert.equal(settledSecond.statusCode, 200, settledSecond.body);
  assert.equal(settledSecond.json<{ session: { minted: number } }>().session.minted, 0);
  const bobPayoutRows = ledgerFor(harness, bob.id).filter((row) => row.reason === "game_payout");
  assert.equal(bobPayoutRows.length, 2);
  assert.equal(bobPayoutRows.reduce((sum, row) => sum + row.delta, 0), 27);

  // Cancel after settle is refused.
  const cancelSettled = await api(harness, alice, "POST", `/api/miniapps/sessions/${second}/cancel`);
  assert.equal(cancelSettled.statusCode, 409, cancelSettled.body);
});

test("settle supports maxPayout minting and refuses payouts above the limit", async (t) => {
  const ctx = await setup({ id: "mint-app", maxStake: 10, maxPayout: 50 });
  const { harness, alice, bob, appId, groupId } = ctx;
  t.after(() => harness.close());
  const sessionId = await openSession(harness, alice, appId, groupId);
  await api(harness, bob, "POST", `/api/miniapps/sessions/${sessionId}/join`);
  await api(harness, alice, "POST", `/api/miniapps/sessions/${sessionId}/stake`, { amount: 10 });
  await api(harness, bob, "POST", `/api/miniapps/sessions/${sessionId}/stake`, { amount: 10 });

  const above = await api(harness, alice, "POST", `/api/miniapps/sessions/${sessionId}/settle`, {
    payouts: [{ userId: bob.id, amount: 51 }],
  });
  assert.equal(above.statusCode, 409, above.body);
  assert.equal(above.json<{ error: { code: string } }>().error.code, "payout_exceeds_limit");

  const settled = await api(harness, alice, "POST", `/api/miniapps/sessions/${sessionId}/settle`, {
    payouts: [{ userId: bob.id, amount: 40 }],
  });
  assert.equal(settled.statusCode, 200, settled.body);
  const session = settled.json<{ session: { minted: number; status: string } }>().session;
  assert.equal(session.status, "settled");
  assert.equal(session.minted, 20);
  assert.deepEqual(
    ledgerFor(harness, bob.id)
      .filter((row) => row.reason === "game_payout")
      .map((row) => row.delta),
    [40],
  );

  // A manifest without the settle permission is refused even for the owner.
  const noSettle = await createGameApp(harness, ctx.admin, {
    id: "no-settle",
    permissions: ["members", "stake"],
  });
  const noSettleSession = await openSession(harness, alice, noSettle.id, groupId);
  const denied = await api(harness, alice, "POST", `/api/miniapps/sessions/${noSettleSession}/settle`, {
    payouts: [],
  });
  assert.equal(denied.statusCode, 403, denied.body);
});

test("cancel refunds every stake; owner/admin rules and audit row", async (t) => {
  const ctx = await setup({ id: "cancel-app", maxStake: 20 });
  const { harness, admin, alice, bob, carol, appId, groupId } = ctx;
  t.after(() => harness.close());
  const sessionId = await openSession(harness, alice, appId, groupId);
  await api(harness, bob, "POST", `/api/miniapps/sessions/${sessionId}/join`);
  await api(harness, carol, "POST", `/api/miniapps/sessions/${sessionId}/join`);
  await api(harness, alice, "POST", `/api/miniapps/sessions/${sessionId}/stake`, { amount: 5 });
  await api(harness, bob, "POST", `/api/miniapps/sessions/${sessionId}/stake`, { amount: 10 });

  const forb = await api(harness, bob, "POST", `/api/miniapps/sessions/${sessionId}/cancel`);
  assert.equal(forb.statusCode, 403, forb.body);
  assert.equal(forb.json<{ error: { code: string } }>().error.code, "forbidden");

  const cancelled = await api(harness, alice, "POST", `/api/miniapps/sessions/${sessionId}/cancel`);
  assert.equal(cancelled.statusCode, 200, cancelled.body);
  assert.equal(cancelled.json<{ session: { status: string } }>().session.status, "cancelled");

  assert.deepEqual(
    ledgerFor(harness, alice.id)
      .filter((row) => row.reason === "game_refund")
      .map((row) => row.delta),
    [5],
  );
  assert.deepEqual(
    ledgerFor(harness, bob.id)
      .filter((row) => row.reason === "game_refund")
      .map((row) => row.delta),
    [10],
  );
  assert.deepEqual(
    ledgerFor(harness, carol.id).filter((row) => row.reason === "game_refund"),
    [],
  );
  assert.deepEqual(
    (await api(harness, alice, "GET", "/api/tokens/me")).json<{ balance: { balance: number } }>().balance.balance,
    50,
  );
  assert.deepEqual(
    (await api(harness, bob, "GET", "/api/tokens/me")).json<{ balance: { balance: number } }>().balance.balance,
    50,
  );
  const twice = await api(harness, alice, "POST", `/api/miniapps/sessions/${sessionId}/cancel`);
  assert.equal(twice.statusCode, 409, twice.body);

  // Admin cancel works across conversations and writes an audit row.
  const adminSession = await openSession(harness, alice, appId, groupId);
  await api(harness, alice, "POST", `/api/miniapps/sessions/${adminSession}/stake`, { amount: 7 });
  const adminCancel = await api(
    harness,
    admin,
    "POST",
    `/api/admin/miniapps/sessions/${adminSession}/cancel`,
  );
  assert.equal(adminCancel.statusCode, 200, adminCancel.body);
  assert.equal(adminCancel.json<{ session: { status: string } }>().session.status, "cancelled");
  assert.deepEqual(
    ledgerFor(harness, alice.id)
      .filter((row) => row.reason === "game_refund")
      .map((row) => row.delta),
    [5, 7],
  );
  const audit = harness.db.get<{ action: string; target: string; detail: string }>(
    `SELECT action, target, detail FROM admin_audit WHERE action = 'miniapp.session.cancel'`,
  );
  assert.equal(audit?.target, `session:${adminSession}`);
  assert.equal(JSON.parse(audit?.detail ?? "{}").refunded, 7);
});

test("abandon sweep uses the injected clock, refunds and broadcasts", async (t) => {
  const ctx = await setup({ id: "sweep-app", maxStake: 20 });
  const { harness, alice, bob, appId, groupId } = ctx;
  t.after(() => harness.close());
  const fresh = await openSession(harness, alice, appId, groupId);
  const stale = await openSession(harness, alice, appId, groupId);
  await api(harness, bob, "POST", `/api/miniapps/sessions/${stale}/join`);
  await api(harness, alice, "POST", `/api/miniapps/sessions/${stale}/stake`, { amount: 5 });
  await api(harness, bob, "POST", `/api/miniapps/sessions/${stale}/stake`, { amount: 5 });

  const now = Date.now();
  harness.db.run(
    `UPDATE game_sessions SET updated_at = ? WHERE id = ?`,
    now - 24 * 60 * 60 * 1000 - 1,
    stale,
  );
  const socket = connect(harness, bob);
  const closed = sweepAbandoned(harness.db, harness.hub, now, harness.app.log);
  assert.equal(closed, 1);

  const staleRow = harness.db.get<{ status: string }>(
    `SELECT status FROM game_sessions WHERE id = ?`,
    stale,
  );
  assert.equal(staleRow?.status, "abandoned");
  const freshRow = harness.db.get<{ status: string }>(
    `SELECT status FROM game_sessions WHERE id = ?`,
    fresh,
  );
  assert.equal(freshRow?.status, "open");
  assert.deepEqual(
    ledgerFor(harness, alice.id)
      .filter((row) => row.reason === "game_refund")
      .map((row) => row.delta),
    [5],
  );
  assert.deepEqual(
    ledgerFor(harness, bob.id)
      .filter((row) => row.reason === "game_refund")
      .map((row) => row.delta),
    [5],
  );
  assert.equal(
    socket.frames.some(
      (frame) => frame.t === "miniapp.session.updated" && frame.sessionId === stale,
    ),
    true,
  );
  assert.equal(sweepAbandoned(harness.db, harness.hub, now, harness.app.log), 0);
});
