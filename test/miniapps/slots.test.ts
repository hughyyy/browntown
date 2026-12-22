import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import {
  MAX_SPIN_STAKE,
  SYMBOLS,
  canSpin,
  payoutFor,
  spinReels,
  stakedIn,
  totalWinnings,
  type SlotSymbol,
} from "../../miniapps/slots/game.js";
import { api, makeHarness, seedUser } from "./helpers.js";

test("payoutFor covers every pay-table branch and rejects invalid input", () => {
  assert.equal(payoutFor(["seven", "seven", "seven"], 5), 50);
  assert.equal(payoutFor(["bell", "bell", "bell"], 5), 25);
  assert.equal(payoutFor(["cherry", "cherry", "cherry"], 5), 15);
  assert.equal(payoutFor(["lemon", "lemon", "lemon"], 5), 10);

  // Three cherries pays 3x, not the 1x two-cherry rule.
  assert.equal(payoutFor(["cherry", "cherry", "cherry"], 1), 3);

  // Any two cherries pays 1x stake.
  assert.equal(payoutFor(["cherry", "cherry", "bell"], 5), 5);
  assert.equal(payoutFor(["bell", "cherry", "cherry"], 5), 5);
  assert.equal(payoutFor(["cherry", "lemon", "cherry"], 5), 5);

  // No win: one cherry, mixed symbols, or an empty set.
  assert.equal(payoutFor(["cherry", "bell", "lemon"], 5), 0);
  assert.equal(payoutFor(["seven", "bell", "lemon"], 5), 0);
  assert.equal(payoutFor(["seven", "seven", "bell"], 5), 0);

  // Stake 1 yields the multipliers directly.
  assert.equal(payoutFor(["seven", "seven", "seven"], 1), 10);
  assert.equal(payoutFor(["cherry", "cherry", "seven"], 1), 1);

  // Invalid stakes and reels pay nothing.
  assert.equal(payoutFor(["seven", "seven", "seven"], 0), 0);
  assert.equal(payoutFor(["seven", "seven", "seven"], -2), 0);
  assert.equal(payoutFor(["seven", "seven", "seven"], 1.5), 0);
  assert.equal(payoutFor(["seven", "seven"], 5), 0);
  assert.equal(payoutFor(["seven", "seven", "seven", "seven"], 5), 0);
  assert.equal(payoutFor(["seven", "seven", "star"], 5), 0);
  assert.equal(payoutFor(null, 5), 0);
});

test("spinReels uses injected RNG uniformly and maps all four symbols", () => {
  const seenMax: number[] = [];
  const picks = [0, 1, 2];
  const reels = spinReels((maxExclusive) => {
    seenMax.push(maxExclusive);
    const value = picks.shift();
    if (value === undefined) throw new Error("unexpected extra draw");
    return value;
  });
  assert.deepEqual(seenMax, [4, 4, 4]);
  assert.equal(seenMax[0], SYMBOLS.length);
  assert.deepEqual(reels, ["seven", "bell", "cherry"]);

  for (let index = 0; index < SYMBOLS.length; index += 1) {
    assert.deepEqual(spinReels(() => index), [SYMBOLS[index], SYMBOLS[index], SYMBOLS[index]]);
  }

  // A cycling uniform stub distributes the 3 reels evenly over the 4 symbols.
  const counts = new Map<SlotSymbol, number>(SYMBOLS.map((symbol) => [symbol, 0]));
  let cursor = 0;
  for (let spin = 0; spin < 400; spin += 1) {
    const rolled = spinReels(() => {
      const value = cursor % SYMBOLS.length;
      cursor += 1;
      return value;
    });
    for (const symbol of rolled) counts.set(symbol, (counts.get(symbol) ?? 0) + 1);
  }
  for (const symbol of SYMBOLS) assert.equal(counts.get(symbol), 300);

  // Invalid RNG output is refused rather than wrapping around.
  assert.throws(() => spinReels(() => SYMBOLS.length));
  assert.throws(() => spinReels(() => -1));
  assert.throws(() => spinReels(() => 1.5));

  // Default source: crypto-backed, valid reels on every roll.
  for (let spin = 0; spin < 50; spin += 1) {
    const rolled = spinReels();
    assert.equal(rolled.length, 3);
    for (const symbol of rolled) assert.ok(SYMBOLS.includes(symbol));
  }
});

test("totalWinnings accumulates spin payouts and ignores other action types", () => {
  const actions = [
    {
      seq: 1,
      type: "spin",
      payload: { stake: 5, reels: ["seven", "seven", "seven"], payout: 50 },
    },
    { seq: 2, type: "note", payload: { stake: 100, payout: 999 } },
    {
      seq: 3,
      type: "spin",
      payload: { stake: 2, reels: ["cherry", "cherry", "bell"], payout: 2 },
    },
    {
      seq: 4,
      type: "spin",
      payload: { stake: 1, reels: ["bell", "lemon", "seven"], payout: 0 },
    },
    // Missing payout falls back to the pay table.
    { seq: 5, type: "spin", payload: { stake: 3, reels: ["bell", "bell", "bell"] } },
  ];
  assert.equal(totalWinnings(actions), 50 + 2 + 0 + 15);
  assert.equal(stakedIn(actions), 5 + 2 + 1 + 3);
  assert.equal(totalWinnings([]), 0);
  assert.equal(totalWinnings(actions.slice(0, 1)), 50);
});

test("canSpin enforces 1..5 per-spin stakes and the session stake cap", () => {
  assert.equal(MAX_SPIN_STAKE, 5);
  assert.equal(canSpin([], 1, 20), true);
  assert.equal(canSpin([], 5, 20), true);
  assert.equal(canSpin([], 0, 20), false);
  assert.equal(canSpin([], 6, 20), false);
  assert.equal(canSpin([], 2.5, 20), false);
  assert.equal(canSpin([], 5, 0), false);

  const spin = (stake: number) => ({
    type: "spin",
    payload: { stake, reels: ["seven", "bell", "lemon"], payout: 0 },
  });

  const fifteen = [spin(5), spin(5), spin(5)];
  assert.equal(canSpin(fifteen, 5, 20), true);
  assert.equal(canSpin(fifteen, 4, 20), true);
  assert.equal(canSpin(fifteen, 6, 20), false);

  const eighteen = [spin(5), spin(5), spin(5), spin(3)];
  assert.equal(canSpin(eighteen, 2, 20), true);
  assert.equal(canSpin(eighteen, 3, 20), false);

  const twenty = [spin(5), spin(5), spin(5), spin(5)];
  assert.equal(canSpin(twenty, 1, 20), false);
  assert.equal(canSpin(twenty, 5, 20), false);
  assert.equal(stakedIn(twenty), 20);

  // A smaller session maxStake is respected; 6+ per spin is never allowed.
  const ten = [spin(5), spin(5)];
  assert.equal(canSpin(ten, 1, 10), false);
  assert.equal(canSpin([], 5, 10), true);
  assert.equal(canSpin([], 10, 20), false);

  // Non-spin actions do not consume the stake cap.
  const other = [{ type: "other", payload: { stake: 999 } }];
  assert.equal(canSpin(other, 5, 20), true);
});

test("built-in slots manifest loads and is listed via makeHarness", async (t) => {
  const harness = await makeHarness({
    miniappsDir: join(process.cwd(), "miniapps"),
  });
  t.after(() => harness.close());
  const player = seedUser(harness, { handle: "slot-player" });

  const response = await api(harness, player, "GET", "/api/miniapps");
  assert.equal(response.statusCode, 200, response.body);
  const apps = response.json<{
    apps: Array<{
      id: string;
      name: string;
      version: string;
      description: string | null;
      entry: string;
      icon: string | null;
      players: { min: number; max: number };
      permissions: string[];
      maxStake: number;
      maxPayout: number;
      enabled: boolean;
      builtin: boolean;
    }>;
  }>().apps;

  const slots = apps.find((app) => app.id === "slots");
  assert.ok(slots, "slots should be listed as a built-in app");
  assert.equal(slots.name, "Slots");
  assert.equal(slots.version, "0.1.0");
  assert.equal(slots.entry, "index.html");
  assert.equal(slots.icon, "icon.svg");
  assert.deepEqual(slots.players, { min: 1, max: 1 });
  assert.deepEqual(
    [...slots.permissions].sort(),
    ["members", "settle", "stake", "state"],
  );
  assert.equal(slots.maxStake, 20);
  assert.equal(slots.maxPayout, 500);
  assert.equal(slots.enabled, true);
  assert.equal(slots.builtin, true);
});
