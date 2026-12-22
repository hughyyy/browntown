// Pure slot-machine rules (FR-74, docs/09-miniapps.md §14.8). No DOM, no bridge.
// Pay table: three sevens 10x, three bells 5x, three cherries 3x, three lemons 2x,
// any two cherries 1x (when not three), else 0.

export const SYMBOLS = Object.freeze(["seven", "bell", "cherry", "lemon"]);
export const MAX_SPIN_STAKE = 5;
export const DEFAULT_MAX_STAKE = 20;

const SYMBOL_SET = new Set(SYMBOLS);

function validReels(reels) {
  return (
    Array.isArray(reels) &&
    reels.length === 3 &&
    reels.every((symbol) => SYMBOL_SET.has(symbol))
  );
}

function spinPayload(action) {
  if (!action || typeof action !== "object" || action.type !== "spin") return null;
  const payload = action.payload;
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  return payload;
}

/** Payout for one 3-reel spin at the given integer stake (1+). Invalid input pays 0. */
export function payoutFor(reels, stake) {
  if (!Number.isInteger(stake) || stake < 1) return 0;
  if (!validReels(reels)) return 0;

  const [first, second, third] = reels;
  if (first === second && second === third) {
    if (first === "seven") return stake * 10;
    if (first === "bell") return stake * 5;
    if (first === "cherry") return stake * 3;
    if (first === "lemon") return stake * 2;
  }

  const cherries = reels.filter((symbol) => symbol === "cherry").length;
  if (cherries === 2) return stake;
  return 0;
}

function cryptoRandomInt(maxExclusive) {
  if (!Number.isInteger(maxExclusive) || maxExclusive <= 0) {
    throw new RangeError("maxExclusive must be a positive integer");
  }
  const cryptoObj = globalThis.crypto;
  if (!cryptoObj || typeof cryptoObj.getRandomValues !== "function") {
    throw new Error("crypto.getRandomValues is unavailable");
  }
  const limit = Math.floor(0x1_0000_0000 / maxExclusive) * maxExclusive;
  const buffer = new Uint32Array(1);
  for (;;) {
    cryptoObj.getRandomValues(buffer);
    if (buffer[0] < limit) return buffer[0] % maxExclusive;
  }
}

/**
 * Roll three reels uniformly over SYMBOLS using `randomInt(maxExclusive)`.
 * The default source is crypto.getRandomValues; pass an injected function for tests.
 */
export function spinReels(randomInt = cryptoRandomInt) {
  if (typeof randomInt !== "function") {
    throw new TypeError("randomInt must be a function");
  }
  const reels = [];
  for (let index = 0; index < 3; index += 1) {
    const picked = randomInt(SYMBOLS.length);
    if (!Number.isInteger(picked) || picked < 0 || picked >= SYMBOLS.length) {
      throw new RangeError(`randomInt returned invalid index: ${String(picked)}`);
    }
    reels.push(SYMBOLS[picked]);
  }
  return reels;
}

/** Total tokens staked across the ordered spin actions in the log. */
export function stakedIn(actions) {
  if (!Array.isArray(actions)) return 0;
  let total = 0;
  for (const action of actions) {
    const payload = spinPayload(action);
    if (!payload) continue;
    if (Number.isInteger(payload.stake) && payload.stake > 0) total += payload.stake;
  }
  return total;
}

/** Accumulated winnings across the ordered spin actions in the log. */
export function totalWinnings(actions) {
  if (!Array.isArray(actions)) return 0;
  let total = 0;
  for (const action of actions) {
    const payload = spinPayload(action);
    if (!payload) continue;
    if (Number.isInteger(payload.payout) && payload.payout >= 0) {
      total += payload.payout;
    } else if (
      validReels(payload.reels) &&
      Number.isInteger(payload.stake) &&
      payload.stake > 0
    ) {
      total += payoutFor(payload.reels, payload.stake);
    }
  }
  return total;
}

/** Whether a 1..5 integer stake fits within the session's accumulated stake cap. */
export function canSpin(actions, stake, maxStake) {
  if (!Number.isInteger(stake) || stake < 1 || stake > MAX_SPIN_STAKE) return false;
  if (!Number.isInteger(maxStake) || maxStake < 1) return false;
  return stakedIn(actions) + stake <= maxStake;
}
