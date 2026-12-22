import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import {
  allReady,
  applyAction,
  createInitialState,
  currentTurn,
  isValidBid,
  nextAliveAfter,
  reduceActions,
  type LiarsDiceAction,
  type LiarsDiceSession,
  type LiarsDiceState,
} from "../../miniapps/liars-dice/game.js";
import { api, makeHarness, seedUser } from "./helpers.js";

function makeSession(
  ids: number[],
  ownerId: number = ids[0] ?? 0,
  staked: number[] = ids.map(() => 1),
): LiarsDiceSession {
  return {
    ownerId,
    players: ids.map((userId, index) => ({ userId, staked: staked[index] ?? 0 })),
    pot: staked.reduce((sum, amount) => sum + amount, 0),
  };
}

function step(
  state: LiarsDiceState,
  session: LiarsDiceSession,
  userId: number,
  type: string,
  payload?: unknown,
): LiarsDiceState {
  return applyAction(state, { userId, type, payload }, session);
}

function readyAll(state: LiarsDiceState, session: LiarsDiceSession): LiarsDiceState {
  let next = state;
  for (const id of state.alive) {
    next = step(next, session, id, "ready", { count: next.diceCount[id] });
  }
  return next;
}

function beginGame(session: LiarsDiceSession): LiarsDiceState {
  let state = step(createInitialState(), session, session.ownerId, "start");
  state = readyAll(state, session);
  state = step(state, session, session.ownerId, "round", { round: state.round });
  return state;
}

function revealAll(
  state: LiarsDiceState,
  session: LiarsDiceSession,
  diceByUser: Record<number, number[]>,
): LiarsDiceState {
  let next = state;
  for (const id of state.alive) {
    next = step(next, session, id, "reveal", { dice: diceByUser[id] });
  }
  return next;
}

test("opening bid validation and start/ready/round gates", () => {
  const session = makeSession([1, 2, 3], 1);
  let state = createInitialState();

  // Lobby ignores ready; only the owner can start; needs >= 2 staked players.
  state = step(state, session, 1, "ready", { count: 5 });
  assert.equal(state.phase, "lobby");
  state = step(state, session, 2, "start");
  assert.equal(state.phase, "lobby");
  const oneStaked = makeSession([1, 2], 1, [1, 0]);
  assert.equal(step(createInitialState(), oneStaked, 1, "start").phase, "lobby");

  state = step(createInitialState(), session, 1, "start");
  assert.equal(state.phase, "rounds");
  assert.equal(state.round, 1);
  assert.deepEqual(state.players, [1, 2, 3]);
  assert.deepEqual(state.alive, [1, 2, 3]);
  assert.deepEqual(state.diceCount, { 1: 5, 2: 5, 3: 5 });
  assert.equal(state.turn, null);

  // Ready needs the exact remaining dice count and only from alive players.
  const beforeBadReady = state;
  state = step(state, session, 1, "ready", { count: 4 });
  assert.equal(state, beforeBadReady);
  state = step(state, session, 9, "ready", { count: 5 });
  assert.equal(state, beforeBadReady);

  state = step(state, session, 1, "ready", { count: 5 });
  assert.equal(state.ready[1], true);
  // Duplicate ready is a no-op.
  assert.equal(step(state, session, 1, "ready", { count: 5 }), state);

  // Round cannot open before everyone is ready, nor from a non-owner.
  state = step(state, session, 1, "round", { round: 1 });
  assert.equal(state.phase, "rounds");
  state = step(state, session, 2, "ready", { count: 5 });
  state = step(state, session, 3, "ready", { count: 5 });
  assert.equal(allReady(state), true);
  state = step(state, session, 2, "round", { round: 1 });
  assert.equal(state.phase, "rounds");
  // Wrong round number is rejected.
  state = step(state, session, 1, "round", { round: 2 });
  assert.equal(state.phase, "rounds");

  state = step(state, session, 1, "round", { round: 1 });
  assert.equal(state.phase, "bidding");
  assert.equal(state.turn, 1);
  assert.equal(currentTurn(state), 1);
  assert.equal(state.bid, null);

  // Nobody can challenge an opening bid that does not exist.
  assert.equal(step(state, session, 1, "challenge"), state);

  // Bid must come from the player on turn.
  assert.equal(step(state, session, 2, "bid", { quantity: 1, face: 2 }), state);

  // Opening bid validation: quantity >= 1, face 1..6, integers.
  const badOpening: Array<{ quantity?: unknown; face?: unknown }> = [
    { quantity: 0, face: 1 },
    { quantity: -1, face: 1 },
    { quantity: 1, face: 0 },
    { quantity: 1, face: 7 },
    { quantity: 1.5, face: 2 },
    { quantity: 1, face: 2.5 },
    { quantity: "1", face: 2 },
    { face: 3 },
  ];
  for (const bad of badOpening) {
    assert.equal(step(state, session, 1, "bid", bad), state);
    assert.equal(isValidBid(null, { quantity: bad.quantity, face: bad.face }), false);
  }
  assert.equal(isValidBid(null, { quantity: 1, face: 1 }), true);
  assert.equal(isValidBid(null, { quantity: 5, face: 6 }), true);

  state = step(state, session, 1, "bid", { quantity: 1, face: 2 });
  assert.deepEqual(state.bid, { userId: 1, quantity: 1, face: 2 });
  assert.equal(state.turn, 2);
  assert.equal(currentTurn(state), 2);
  assert.equal(state.phase, "bidding");
});

test("higher bid rules: quantity up, or same quantity and higher face", () => {
  const previous = { userId: 1, quantity: 3, face: 4 };
  assert.equal(isValidBid(previous, { quantity: 4, face: 1 }), true);
  assert.equal(isValidBid(previous, { quantity: 3, face: 5 }), true);
  assert.equal(isValidBid(previous, { quantity: 3, face: 4 }), false);
  assert.equal(isValidBid(previous, { quantity: 3, face: 3 }), false);
  assert.equal(isValidBid(previous, { quantity: 2, face: 6 }), false);
  assert.equal(isValidBid(previous, { quantity: 2, face: 1 }), false);
  assert.equal(isValidBid(previous, { quantity: 4, face: 7 }), false);
  assert.equal(isValidBid(previous, { quantity: 4.5, face: 2 }), false);

  const session = makeSession([1, 2, 3], 1);
  let state = beginGame(session);
  assert.equal(state.turn, 1);
  // 2 x 3 by player 1.
  state = step(state, session, 1, "bid", { quantity: 2, face: 3 });
  assert.equal(state.turn, 2);
  // Invalid lower bids leave the state untouched and turn unchanged.
  for (const bad of [
    { quantity: 2, face: 3 },
    { quantity: 2, face: 2 },
    { quantity: 1, face: 6 },
    { quantity: 0, face: 6 },
  ]) {
    assert.equal(step(state, session, 2, "bid", bad), state);
  }
  // Same quantity, higher face is valid.
  state = step(state, session, 2, "bid", { quantity: 2, face: 4 });
  assert.deepEqual(state.bid, { userId: 2, quantity: 2, face: 4 });
  assert.equal(state.turn, 3);
  // Higher quantity with any face is valid; turn wraps to player 1.
  state = step(state, session, 3, "bid", { quantity: 3, face: 1 });
  assert.deepEqual(state.bid, { userId: 3, quantity: 3, face: 1 });
  assert.equal(state.turn, 1);

  // Only the player on turn may challenge; a challenge opens the reveal phase.
  assert.equal(step(state, session, 2, "challenge"), state);
  state = step(state, session, 1, "challenge");
  assert.equal(state.phase, "reveal");
  assert.equal(state.challenger, 1);
  assert.equal(currentTurn(state), null);
  assert.equal(state.turn, null);
});

test("challenge resolution: bid stands when total >= quantity, otherwise fails", () => {
  // Bid stands: 2 fours claimed, 3 fours across all dice -> challenger loses.
  const session = makeSession([1, 2], 1);
  let state = beginGame(session);
  state = step(state, session, 1, "bid", { quantity: 2, face: 4 });
  state = step(state, session, 2, "challenge");
  assert.equal(state.phase, "reveal");
  assert.equal(state.challenger, 2);

  // Invalid reveals are ignored.
  assert.equal(step(state, session, 1, "reveal", { dice: [4, 4] }), state);
  assert.equal(step(state, session, 1, "reveal", { dice: [4, 4, 4, 4, 7] }), state);
  assert.equal(step(state, session, 3, "reveal", { dice: [4, 4, 4, 4, 4] }), state);

  state = step(state, session, 1, "reveal", { dice: [4, 4, 1, 2, 3] });
  assert.equal(state.phase, "reveal");
  assert.equal(state.outcome, null);
  assert.equal(step(state, session, 1, "reveal", { dice: [6, 6, 6, 6, 6] }), state);

  state = step(state, session, 2, "reveal", { dice: [4, 1, 2, 3, 5] });
  assert.equal(state.phase, "rounds");
  assert.equal(state.round, 2);
  assert.equal(state.outcome?.total, 3);
  assert.equal(state.outcome?.bidStands, true);
  assert.equal(state.outcome?.bidderId, 1);
  assert.equal(state.outcome?.challengerId, 2);
  assert.equal(state.outcome?.loserId, 2);
  assert.equal(state.outcome?.loserDice, 4);
  assert.equal(state.outcome?.eliminated, null);
  assert.equal(state.outcome?.winnerId, null);
  assert.equal(state.diceCount[2], 4);
  assert.equal(state.diceCount[1], 5);
  assert.equal(state.loser, 2);
  assert.equal(state.turn, null);
  assert.equal(state.bid, null);

  // Bid fails: 3 sixes claimed, only 1 six on the table -> bidder loses.
  const session2 = makeSession([1, 2], 1);
  let failed = beginGame(session2);
  failed = step(failed, session2, 1, "bid", { quantity: 3, face: 6 });
  failed = step(failed, session2, 2, "challenge");
  failed = revealAll(failed, session2, {
    1: [6, 1, 2, 3, 4],
    2: [1, 2, 3, 4, 5],
  });
  assert.equal(failed.outcome?.total, 1);
  assert.equal(failed.outcome?.bidStands, false);
  assert.equal(failed.outcome?.loserId, 1);
  assert.equal(failed.outcome?.bidderId, 1);
  assert.equal(failed.diceCount[1], 4);
  assert.equal(failed.diceCount[2], 5);
  assert.equal(failed.phase, "rounds");
  assert.equal(failed.round, 2);

  // Boundary: total === quantity means the bid stands.
  const session3 = makeSession([1, 2], 1);
  let exact = beginGame(session3);
  exact = step(exact, session3, 1, "bid", { quantity: 2, face: 5 });
  exact = step(exact, session3, 2, "challenge");
  exact = revealAll(exact, session3, {
    1: [5, 5, 1, 2, 3],
    2: [1, 2, 3, 4, 6],
  });
  assert.equal(exact.outcome?.total, 2);
  assert.equal(exact.outcome?.bidStands, true);
  assert.equal(exact.outcome?.loserId, 2);
});

test("die loss, elimination, rotation and winner detection", () => {
  // Three players: round 1 loser is player 1 (bid fails), so round 2 opens
  // with the next alive player after the loser: player 2.
  const session = makeSession([1, 2, 3], 1);
  let state = beginGame(session);
  assert.equal(state.turn, 1);
  state = step(state, session, 1, "bid", { quantity: 1, face: 6 });
  state = step(state, session, 2, "challenge");
  state = revealAll(state, session, {
    1: [1, 2, 3, 4, 5],
    2: [1, 2, 3, 4, 5],
    3: [1, 2, 3, 4, 5],
  });
  assert.equal(state.outcome?.bidStands, false);
  assert.equal(state.outcome?.loserId, 1);
  assert.equal(state.diceCount[1], 4);
  assert.equal(state.phase, "rounds");
  assert.equal(state.round, 2);

  state = readyAll(state, session);
  state = step(state, session, 1, "round", { round: 2 });
  assert.equal(state.phase, "bidding");
  assert.equal(state.turn, 2, "round 2 starts after the previous loser");
  assert.deepEqual(state.alive, [1, 2, 3]);

  // Rotation helper skips eliminated players and wraps around.
  assert.equal(nextAliveAfter([1, 2, 3], [1, 3], 2), 3);
  assert.equal(nextAliveAfter([1, 2, 3], [1, 3], 3), 1);
  assert.equal(nextAliveAfter([1, 2, 3], [2], 1), 2);

  // Two players: player 2 challenges and loses every round until eliminated.
  const duel = makeSession([1, 2], 1);
  let game = step(createInitialState(), duel, 1, "start");
  for (let round = 1; round <= 5; round += 1) {
    assert.equal(game.phase, "rounds");
    assert.equal(game.round, round);
    game = readyAll(game, duel);
    game = step(game, duel, 1, "round", { round });
    assert.equal(game.phase, "bidding");
    assert.equal(game.turn, 1);
    game = step(game, duel, 1, "bid", { quantity: 1, face: 1 });
    assert.equal(game.turn, 2);
    game = step(game, duel, 2, "challenge");
    assert.equal(game.phase, "reveal");
    const ones = Array<number>(game.diceCount[1]).fill(1);
    const twos = Array<number>(game.diceCount[2]).fill(2);
    game = revealAll(game, duel, { 1: ones, 2: twos });
    assert.equal(game.outcome?.bidStands, true);
    assert.equal(game.outcome?.loserId, 2);
    assert.equal(game.diceCount[2], 5 - round);
    if (round < 5) {
      assert.equal(game.phase, "rounds");
      assert.equal(game.outcome?.eliminated, null);
    } else {
      assert.equal(game.phase, "game-over");
      assert.equal(game.outcome?.eliminated, 2);
      assert.equal(game.outcome?.loserDice, 0);
      assert.equal(game.outcome?.winnerId, 1);
      assert.deepEqual(game.alive, [1]);
      assert.equal(game.winner, 1);
      assert.equal(game.turn, null);
      // Game-over ignores further game actions.
      assert.equal(step(game, duel, 1, "bid", { quantity: 1, face: 1 }), game);
      assert.equal(step(game, duel, 1, "ready", { count: 5 }), game);
    }
  }
});

test("full sample game folded from the ordered action log to a winner", () => {
  const session = makeSession([1, 2], 1);
  const actions: LiarsDiceAction[] = [];
  let seq = 0;
  const push = (userId: number, type: string, payload?: unknown) => {
    seq += 1;
    actions.push({ seq, userId, type, payload });
  };
  const readyBoth = (state: LiarsDiceState) => {
    for (const id of state.alive) push(id, "ready", { count: state.diceCount[id] });
  };

  let state = createInitialState();
  push(1, "start");
  state = reduceActions(actions, session);
  assert.equal(state.phase, "rounds");

  for (let round = 1; round <= 5; round += 1) {
    readyBoth(state);
    push(1, "round", { round });
    push(1, "bid", { quantity: 1, face: 2 });
    push(2, "challenge");
    // Player 1 actually holds at least one 2 every round; player 2 loses.
    push(1, "reveal", { dice: [2, ...Array<number>(state.diceCount[1] - 1).fill(3)] });
    push(2, "reveal", { dice: Array<number>(state.diceCount[2]).fill(4) });
    state = reduceActions(actions, session);
    assert.equal(state.outcome?.bidStands, true);
    assert.equal(state.outcome?.loserId, 2);
  }

  assert.equal(state.phase, "game-over");
  assert.equal(state.winner, 1);
  assert.equal(state.round, 5);
  assert.deepEqual(state.alive, [1]);
  assert.deepEqual(state.diceCount, { 1: 5, 2: 0 });
  assert.equal(state.outcome?.eliminated, 2);
  assert.equal(state.outcome?.winnerId, 1);
  // The winner receives the whole pot.
  const payouts = state.winner === null ? [] : [{ userId: state.winner, amount: session.pot ?? 0 }];
  assert.deepEqual(payouts, [{ userId: 1, amount: 2 }]);
  // A duplicate fold of the same log is deterministic.
  assert.deepEqual(reduceActions(actions, session), state);
});

test("manifest loads via makeHarness with the repo miniapps directory", async (t) => {
  const harness = await makeHarness({ miniappsDir: join(process.cwd(), "miniapps") });
  t.after(() => harness.close());
  const user = seedUser(harness, { handle: "liars-viewer" });
  const response = await api(harness, user, "GET", "/api/miniapps");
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
  const app = apps.find((candidate) => candidate.id === "liars-dice");
  assert.ok(app, "liars-dice must be listed as a built-in app");
  assert.equal(app.name, "Liar's Dice");
  assert.equal(app.version, "0.1.0");
  assert.equal(app.entry, "index.html");
  assert.equal(app.icon, "icon.svg");
  assert.deepEqual(app.players, { min: 2, max: 6 });
  assert.deepEqual(app.permissions, ["members", "stake", "state", "settle"]);
  assert.equal(app.maxStake, 1);
  assert.equal(app.maxPayout, 0);
  assert.equal(app.enabled, true);
  assert.equal(app.builtin, true);
});
