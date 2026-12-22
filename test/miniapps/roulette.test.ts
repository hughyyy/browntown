import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import {
  BETTING_MS,
  RED_NUMBERS,
  RESULT_MS,
  SPIN_MS,
  WHEEL_ORDER,
  betsForSpin,
  betsFromActions,
  colorOf,
  computePayouts,
  createBettingState,
  createResultState,
  createSpinningState,
  deriveGame,
  payoutFor,
  wheelAngle,
  winningNumberFromActions,
} from "../../miniapps/roulette/game.js";
import type { PlacedBet } from "../../miniapps/roulette/game.js";
import { api, makeHarness, seedUser } from "./helpers.js";

test("colorOf handles green 0, the red set and black pockets", () => {
  assert.equal(colorOf(0), "green");
  assert.equal(colorOf(1), "red");
  assert.equal(colorOf(2), "black");
  assert.equal(colorOf(36), "red");
  assert.equal(colorOf(35), "black");
  assert.equal(RED_NUMBERS.length, 18);
  for (const number of RED_NUMBERS) assert.equal(colorOf(number), "red");
  for (let number = 1; number <= 36; number += 1) {
    if (!RED_NUMBERS.includes(number)) assert.equal(colorOf(number), "black");
  }
});

test("payoutFor pays red/black 2x, excludes 0, and pays a straight number 10x", () => {
  assert.equal(payoutFor({ kind: "red", amount: 5 }, 1), 10);
  assert.equal(payoutFor({ kind: "red", amount: 5 }, 2), 0);
  assert.equal(payoutFor({ kind: "red", amount: 5 }, 0), 0);
  assert.equal(payoutFor({ kind: "black", amount: 7 }, 2), 14);
  assert.equal(payoutFor({ kind: "black", amount: 7 }, 0), 0);
  assert.equal(payoutFor({ kind: "black", amount: 7 }, 1), 0);
  assert.equal(payoutFor({ kind: "number", number: 17, amount: 3 }, 17), 30);
  assert.equal(payoutFor({ kind: "number", number: 17, amount: 3 }, 18), 0);
  assert.equal(payoutFor({ kind: "number", number: 0, amount: 4 }, 0), 40);
  assert.equal(payoutFor({ kind: "red", amount: 5 }, 1.5), 0);
});

test("betsFromActions selects the current round and aggregates payouts", () => {
  const actions = [
    { seq: 1, userId: 10, type: "bet", payload: { kind: "red", amount: 5 } },
    { seq: 2, userId: 10, type: "bet", payload: { kind: "number", number: 7, amount: 2 } },
    { seq: 3, userId: 20, type: "bet", payload: { kind: "black", amount: 4 } },
    { seq: 4, userId: 20, type: "ready" },
  ];
  const bets = betsFromActions(actions);
  assert.deepEqual(bets, [
    { userId: 10, kind: "red", amount: 5 },
    { userId: 10, kind: "number", number: 7, amount: 2 },
    { userId: 20, kind: "black", amount: 4 },
  ]);

  // Winning 7 (red): player 10 gets 5*2 + 2*10 = 30; player 20's black loses.
  assert.deepEqual(computePayouts(bets, 7), [{ userId: 10, amount: 30 }]);

  // Winning 0 (green): every red/black bet loses, nobody wins.
  assert.deepEqual(computePayouts(bets, 0), []);

  // Winning 2 (black): player 20 gets 4*2 = 8, player 10 loses both.
  assert.deepEqual(computePayouts(bets, 2), [{ userId: 20, amount: 8 }]);

  // After a spin, the current round has no bets yet until new ones arrive.
  const afterSpin = [
    ...actions,
    { seq: 5, userId: 10, type: "spin", payload: { number: 7 } },
    { seq: 6, userId: 20, type: "bet", payload: { kind: "red", amount: 1 } },
  ];
  assert.deepEqual(betsFromActions(afterSpin), [{ userId: 20, kind: "red", amount: 1 }]);
  assert.deepEqual(betsForSpin([
    ...actions.slice(0, 3),
    { seq: 5, userId: 10, type: "spin", payload: { number: 7 } },
  ]), [
    { userId: 10, kind: "red", amount: 5 },
    { userId: 10, kind: "number", number: 7, amount: 2 },
    { userId: 20, kind: "black", amount: 4 },
  ]);
});

test("computePayouts sums multiple bets per player and rejects empty winners", () => {
  const bets: PlacedBet[] = [
    { userId: 1, kind: "red", amount: 2 },
    { userId: 1, kind: "red", amount: 3 },
    { userId: 2, kind: "number", number: 0, amount: 1 },
    { userId: 3, kind: "black", amount: 5 },
  ];
  assert.deepEqual(computePayouts(bets, 12), [{ userId: 1, amount: 10 }]);
  assert.deepEqual(computePayouts(bets, 0), [{ userId: 2, amount: 10 }]);
  assert.deepEqual(computePayouts([], 5), []);
});

test("wheelAngle aligns every pocket and adds requested full turns", () => {
  assert.equal(WHEEL_ORDER.length, 37);
  const step = 360 / 37;
  for (const number of WHEEL_ORDER) {
    const angle = wheelAngle(number);
    const base = angle % 360;
    assert.ok(base >= 0 && base < 360);
    assert.ok(angle >= 5 * 360 - 1e-9);
    const index = WHEEL_ORDER.indexOf(number);
    const expected = ((360 - index * step) % 360 + 360) % 360;
    assert.ok(Math.abs(base - expected) < 1e-9);
  }
  assert.ok(Math.abs(wheelAngle(0, 2) - wheelAngle(0, 5) + 3 * 360) < 1e-9);
  assert.notEqual(wheelAngle(0), wheelAngle(1));
});

test("state helpers and deriveGame transition betting -> spinning -> result", () => {
  const now = 1_000_000;
  const betting = createBettingState(now);
  assert.deepEqual(betting, { phase: "betting", endsAt: now + BETTING_MS, round: 1 });

  const bet = {
    seq: 1,
    userId: 5,
    type: "bet",
    payload: { kind: "number", number: 9, amount: 2 },
  };
  const bettingView = deriveGame([bet], betting, now + 1000);
  assert.equal(bettingView.phase, "betting");
  assert.equal(bettingView.bets.length, 1);
  assert.equal(bettingView.remainingMs, BETTING_MS - 1000);

  const spinAt = now + 2000;
  const spin = { seq: 2, userId: 7, type: "spin", payload: { number: 9 }, at: spinAt };
  const spinningState = createSpinningState(spinAt, 9);
  assert.deepEqual(spinningState, {
    phase: "spinning",
    endsAt: spinAt + SPIN_MS,
    round: 1,
    number: 9,
  });

  const spinning = deriveGame([bet, spin], spinningState, spinAt + 1000);
  assert.equal(spinning.phase, "spinning");
  assert.equal(spinning.number, 9);
  assert.equal(winningNumberFromActions([bet, spin]), 9);

  // Even without the spinning state, the spin action recovers the timeline.
  const recovered = deriveGame([bet, spin], betting, spinAt + 1000);
  assert.equal(recovered.phase, "spinning");
  assert.equal(recovered.number, 9);
  assert.equal(recovered.endsAt, spinAt + SPIN_MS);

  const result = deriveGame([bet, spin], spinningState, spinAt + SPIN_MS + 1);
  assert.equal(result.phase, "result");
  assert.equal(result.number, 9);
  assert.deepEqual(computePayouts(result.bets, result.number ?? -1), [{ userId: 5, amount: 20 }]);

  const resultState = createResultState(spinAt + SPIN_MS, 9);
  assert.deepEqual(resultState, {
    phase: "result",
    endsAt: spinAt + SPIN_MS + RESULT_MS,
    round: 1,
    number: 9,
  });
});

test("roulette manifest loads through the built-in loader and GET /api/miniapps", async (t) => {
  const harness = await makeHarness({ miniappsDir: join(process.cwd(), "miniapps") });
  t.after(() => harness.close());
  const viewer = seedUser(harness, { handle: "roulette-viewer" });

  const response = await api(harness, viewer, "GET", "/api/miniapps");
  assert.equal(response.statusCode, 200, response.body);
  const apps = response.json<{
    apps: Array<{
      id: string;
      name: string;
      version: string;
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
  const roulette = apps.find((app) => app.id === "roulette");
  assert.ok(roulette, "GET /api/miniapps must list roulette");
  assert.equal(roulette.name, "Roulette");
  assert.equal(roulette.version, "0.1.0");
  assert.equal(roulette.entry, "index.html");
  assert.equal(roulette.icon, "icon.svg");
  assert.deepEqual(roulette.players, { min: 1, max: 10 });
  assert.deepEqual(roulette.permissions, ["members", "stake", "state", "settle"]);
  assert.equal(roulette.maxStake, 20);
  assert.equal(roulette.maxPayout, 2000);
  assert.equal(roulette.enabled, true);
  assert.equal(roulette.builtin, true);

  const entry = await harness.app.inject({ method: "GET", url: "/miniapps/roulette/index.html" });
  assert.equal(entry.statusCode, 200);
  assert.match(entry.body, /app\.js/);
  assert.equal(entry.headers["content-security-policy"]?.includes("connect-src 'none'"), true);
  for (const file of ["app.js", "game.js", "style.css", "icon.svg", "bridge.js"]) {
    const served = await harness.app.inject({ method: "GET", url: `/miniapps/roulette/${file}` });
    assert.equal(served.statusCode, 200, `${file} should be served`);
  }
});
