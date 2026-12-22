// Pure roulette rules (FR-72, docs/09-miniapps.md §14.8).
// No DOM, no bridge, no globals: safe to import from node --test.

export const ROUND = 1;
export const BETTING_MS = 30_000;
export const SPIN_MS = 5_000;
export const RESULT_MS = 5_000;

/** Standard European red set; 0 is green and every other pocket is black. */
export const RED_NUMBERS = Object.freeze([
  1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36,
]);

const RED_SET = new Set(RED_NUMBERS);

/** Clockwise pocket order of a single-zero roulette wheel, 0 at the top. */
export const WHEEL_ORDER = Object.freeze([
  0, 32, 15, 19, 4, 21, 2, 25, 17, 34, 6, 27, 13, 36, 11, 30, 8, 23, 10,
  5, 24, 16, 33, 1, 20, 14, 31, 9, 22, 18, 29, 7, 28, 12, 35, 3, 26,
]);

export function isValidNumber(value) {
  return Number.isInteger(value) && value >= 0 && value <= 36;
}

export function colorOf(number) {
  if (number === 0) return "green";
  return RED_SET.has(number) ? "red" : "black";
}

/** Final rotation (degrees) that puts `number` under the fixed top pointer. */
export function wheelAngle(number, turns = 5) {
  const index = WHEEL_ORDER.indexOf(number);
  if (index < 0) return 0;
  const step = 360 / WHEEL_ORDER.length;
  const aligned = ((360 - index * step) % 360 + 360) % 360;
  const fullTurns = Math.max(0, Math.floor(Number(turns) || 0));
  return aligned + fullTurns * 360;
}

/** Validates and normalises a `bet` action payload. */
export function normalizeBet(payload) {
  if (!payload || typeof payload !== "object") return null;
  const { kind, number, amount } = payload;
  if (kind !== "red" && kind !== "black" && kind !== "number") return null;
  if (!Number.isInteger(amount) || amount < 1) return null;
  if (kind === "number") {
    if (!isValidNumber(number)) return null;
    return { kind, number, amount };
  }
  return { kind, amount };
}

/**
 * Bets of the current round: `bet` actions after the previous `spin` action
 * (or from the start when no spin has happened yet).
 */
export function betsFromActions(actions) {
  if (!Array.isArray(actions)) return [];
  let spinIndex = -1;
  for (let i = 0; i < actions.length; i += 1) {
    if (actions[i] && actions[i].type === "spin") spinIndex = i;
  }
  const bets = [];
  for (let i = spinIndex + 1; i < actions.length; i += 1) {
    const action = actions[i];
    if (!action || action.type !== "bet") continue;
    if (!Number.isInteger(action.userId)) continue;
    const bet = normalizeBet(action.payload);
    if (!bet) continue;
    bets.push({ userId: action.userId, ...bet });
  }
  return bets;
}

/**
 * Bets that the latest `spin` action settles: `bet` actions after the spin
 * before it (or from the start) and before the spin itself.
 */
export function betsForSpin(actions) {
  if (!Array.isArray(actions)) return [];
  let spinIndex = -1;
  for (let i = 0; i < actions.length; i += 1) {
    if (actions[i] && actions[i].type === "spin") spinIndex = i;
  }
  if (spinIndex < 0) return [];
  let previousSpin = -1;
  for (let i = spinIndex - 1; i >= 0; i -= 1) {
    if (actions[i] && actions[i].type === "spin") {
      previousSpin = i;
      break;
    }
  }
  const bets = [];
  for (let i = previousSpin + 1; i < spinIndex; i += 1) {
    const action = actions[i];
    if (!action || action.type !== "bet") continue;
    if (!Number.isInteger(action.userId)) continue;
    const bet = normalizeBet(action.payload);
    if (!bet) continue;
    bets.push({ userId: action.userId, ...bet });
  }
  return bets;
}

/** Payout for one bet at the winning number (2x colour, 10x straight). */
export function payoutFor(bet, winningNumber) {
  if (!bet || !isValidNumber(winningNumber)) return 0;
  if (!Number.isInteger(bet.amount) || bet.amount < 1) return 0;
  if (bet.kind === "red" || bet.kind === "black") {
    return colorOf(winningNumber) === bet.kind ? bet.amount * 2 : 0;
  }
  if (bet.kind === "number") {
    return isValidNumber(bet.number) && bet.number === winningNumber ? bet.amount * 10 : 0;
  }
  return 0;
}

/** Aggregated payouts per player, omitting losers; [] when nobody wins. */
export function computePayouts(bets, winningNumber) {
  if (!Array.isArray(bets)) return [];
  const totals = new Map();
  for (const bet of bets) {
    if (!bet || !Number.isInteger(bet.userId)) continue;
    const payout = payoutFor(bet, winningNumber);
    if (payout <= 0) continue;
    totals.set(bet.userId, (totals.get(bet.userId) ?? 0) + payout);
  }
  return [...totals.entries()]
    .map(([userId, amount]) => ({ userId, amount }))
    .sort((a, b) => a.userId - b.userId);
}

/** The number of the latest valid `spin` action, or null. */
export function winningNumberFromActions(actions) {
  if (!Array.isArray(actions)) return null;
  let number = null;
  for (const action of actions) {
    if (!action || action.type !== "spin") continue;
    const payload = action.payload;
    if (payload && typeof payload === "object" && isValidNumber(payload.number)) {
      number = payload.number;
    }
  }
  return number;
}

export function parseGameState(blob) {
  let value = blob;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }
  if (!value || typeof value !== "object") return null;
  const { phase, endsAt, round, number } = value;
  if (phase !== "betting" && phase !== "spinning" && phase !== "result") return null;
  if (typeof endsAt !== "number" || !Number.isFinite(endsAt)) return null;
  const state = {
    phase,
    endsAt,
    round: Number.isInteger(round) && round > 0 ? round : ROUND,
  };
  if (isValidNumber(number)) state.number = number;
  return state;
}

export function createBettingState(now) {
  return { phase: "betting", endsAt: now + BETTING_MS, round: ROUND };
}

export function createSpinningState(now, number) {
  if (!isValidNumber(number)) throw new RangeError("Winning number must be 0..36");
  return { phase: "spinning", endsAt: now + SPIN_MS, round: ROUND, number };
}

export function createResultState(now, number) {
  if (!isValidNumber(number)) throw new RangeError("Winning number must be 0..36");
  return { phase: "result", endsAt: now + RESULT_MS, round: ROUND, number };
}

/**
 * Derives the view every client shows from the session blob + action log.
 * The owner's state carries the authoritative endsAt; the spin action lets a
 * client recover the spin if the state write was missed or the iframe reloaded.
 */
export function deriveGame(actions, stateBlob, now = Date.now()) {
  const list = Array.isArray(actions) ? actions : [];
  let spin = null;
  for (const action of list) {
    if (!action || action.type !== "spin") continue;
    const payload = action.payload;
    if (!payload || typeof payload !== "object" || !isValidNumber(payload.number)) continue;
    spin = {
      number: payload.number,
      at: typeof action.at === "number" && Number.isFinite(action.at) ? action.at : null,
      seq: Number.isInteger(action.seq) ? action.seq : null,
    };
  }

  const parsed = parseGameState(stateBlob);
  let phase = parsed ? parsed.phase : null;
  let endsAt = parsed ? parsed.endsAt : null;
  let number = parsed && isValidNumber(parsed.number) ? parsed.number : null;

  if (spin !== null) {
    number = spin.number;
    if (phase !== "result") {
      if (phase !== "spinning" || parsed === null || parsed.number !== spin.number) {
        phase = "spinning";
        endsAt = (spin.at ?? now) + SPIN_MS;
      }
    }
  }

  if (phase === "spinning" && endsAt !== null && now >= endsAt) {
    phase = "result";
    endsAt += RESULT_MS;
  }

  const frozen = phase === "spinning" || phase === "result";
  const bets = frozen && spin !== null ? betsForSpin(list) : betsFromActions(list);
  return {
    phase,
    endsAt,
    number,
    spinSeq: spin ? spin.seq : null,
    bets,
    remainingMs: phase === null || endsAt === null ? 0 : Math.max(0, endsAt - now),
  };
}
