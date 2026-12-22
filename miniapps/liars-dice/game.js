/**
 * Liar's Dice pure rules (FR-73, docs/09-miniapps.md §14.8).
 *
 * No DOM, no crypto, no timers: `applyAction(state, action, session)` folds the
 * ordered action log into the current game state. All state transitions are
 * pure: an invalid action returns the same state object untouched.
 *
 * Phases:
 *   lobby      -> players buy in (stake 1); owner starts when >= 2 are staked
 *   rounds     -> alive players roll their remaining dice, save them in
 *                 state.private and post `ready {count}`; once all are ready
 *                 the owner posts `round {round}` to open bidding
 *   bidding    -> players take turns: `bid {quantity, face}` must raise the
 *                 previous bid (higher quantity, or same quantity and higher
 *                 face), or `challenge`
 *   reveal     -> every alive player posts `reveal {dice}`; when all are in the
 *                 bid stands at total >= quantity, otherwise it fails; the
 *                 loser loses a die and a player at 0 dice is out
 *   game-over  -> one player remains; the owner settles the pot to them
 */

export const PHASES = ["lobby", "rounds", "bidding", "reveal", "game-over"];
export const STARTING_DICE = 5;
export const MIN_PLAYERS = 2;

export function createInitialState() {
  return {
    phase: "lobby",
    round: 1,
    players: [],
    alive: [],
    diceCount: {},
    ready: {},
    turn: null,
    firstBidder: null,
    bid: null,
    challenger: null,
    reveals: {},
    outcome: null,
    loser: null,
    winner: null,
  };
}

function isDiceFace(value) {
  return Number.isInteger(value) && value >= 1 && value <= 6;
}

function isDiceArray(dice, expectedLength) {
  return (
    Array.isArray(dice) &&
    dice.length === expectedLength &&
    dice.every((die) => isDiceFace(die))
  );
}

function cloneReveals(reveals) {
  const copy = {};
  if (!reveals || typeof reveals !== "object") return copy;
  for (const [userId, dice] of Object.entries(reveals)) {
    copy[userId] = Array.isArray(dice) ? [...dice] : dice;
  }
  return copy;
}

function cloneState(state) {
  return {
    ...state,
    players: [...state.players],
    alive: [...state.alive],
    diceCount: { ...state.diceCount },
    ready: { ...state.ready },
    reveals: cloneReveals(state.reveals),
    bid: state.bid ? { ...state.bid } : null,
    outcome: state.outcome ? { ...state.outcome } : null,
  };
}

/** Counts how many dice show `face`. */
export function countFace(dice, face) {
  if (!Array.isArray(dice)) return 0;
  let total = 0;
  for (const die of dice) {
    if (die === face) total += 1;
  }
  return total;
}

/**
 * Opening bid: any quantity >= 1 and face 1..6.
 * Higher bid: quantity up (any face), or same quantity with a higher face.
 */
export function isValidBid(previousBid, nextBid) {
  if (!nextBid || typeof nextBid !== "object") return false;
  const { quantity, face } = nextBid;
  if (!Number.isInteger(quantity) || quantity < 1) return false;
  if (!isDiceFace(face)) return false;
  if (!previousBid) return true;
  if (quantity > previousBid.quantity) return true;
  return quantity === previousBid.quantity && face > previousBid.face;
}

/** First alive player after `userId` in roster order, wrapping around. */
export function nextAliveAfter(players, alive, userId) {
  if (!Array.isArray(players) || players.length === 0) return null;
  if (!Array.isArray(alive) || alive.length === 0) return null;
  const aliveSet = new Set(alive);
  const start = players.indexOf(userId);
  if (start < 0) return alive[0];
  for (let step = 1; step <= players.length; step += 1) {
    const candidate = players[(start + step) % players.length];
    if (aliveSet.has(candidate)) return candidate;
  }
  return alive[0];
}

/** True when every alive player has readied for the current roll phase. */
export function allReady(state) {
  return state.alive.length > 0 && state.alive.every((id) => Boolean(state.ready[id]));
}

/** The player whose turn it is while bidding, else null. */
export function currentTurn(state) {
  return state.phase === "bidding" ? state.turn : null;
}

function applyStart(state, action, session) {
  if (state.phase !== "lobby") return state;
  if (action.userId !== session.ownerId) return state;
  const roster = [];
  const seen = new Set();
  for (const player of session.players) {
    if (!player || !Number.isInteger(player.userId)) continue;
    if (seen.has(player.userId)) continue;
    if (Number.isInteger(player.staked) && player.staked >= 1) {
      seen.add(player.userId);
      roster.push(player.userId);
    }
  }
  if (roster.length < MIN_PLAYERS) return state;
  const diceCount = {};
  for (const id of roster) diceCount[id] = STARTING_DICE;
  return {
    ...createInitialState(),
    phase: "rounds",
    round: 1,
    players: roster,
    alive: [...roster],
    diceCount,
  };
}

function applyReady(state, action, session) {
  if (state.phase !== "rounds") return state;
  const userId = action.userId;
  if (!state.alive.includes(userId)) return state;
  if (state.ready[userId]) return state;
  const payload = action.payload;
  if (!payload || typeof payload !== "object") return state;
  if (payload.count !== state.diceCount[userId]) return state;
  if (!Number.isInteger(payload.count)) return state;
  const next = cloneState(state);
  next.ready[userId] = true;
  return next;
}

function applyRound(state, action, session) {
  if (state.phase !== "rounds") return state;
  if (action.userId !== session.ownerId) return state;
  const payload = action.payload;
  if (!payload || typeof payload !== "object") return state;
  if (payload.round !== state.round) return state;
  if (state.alive.length < MIN_PLAYERS) return state;
  if (!allReady(state)) return state;

  const firstBidder =
    state.round === 1 || state.loser === null
      ? state.alive[0]
      : nextAliveAfter(state.players, state.alive, state.loser);
  if (firstBidder === null) return state;

  const next = cloneState(state);
  next.phase = "bidding";
  next.turn = firstBidder;
  next.firstBidder = firstBidder;
  next.bid = null;
  next.challenger = null;
  next.reveals = {};
  next.ready = {};
  next.outcome = null;
  return next;
}

function applyBid(state, action, session) {
  if (state.phase !== "bidding") return state;
  if (action.userId !== state.turn) return state;
  if (!isValidBid(state.bid, action.payload)) return state;
  const next = cloneState(state);
  next.bid = {
    userId: action.userId,
    quantity: action.payload.quantity,
    face: action.payload.face,
  };
  next.turn = nextAliveAfter(next.players, next.alive, action.userId);
  return next;
}

function applyChallenge(state, action) {
  if (state.phase !== "bidding") return state;
  if (action.userId !== state.turn) return state;
  if (!state.bid) return state;
  const next = cloneState(state);
  next.phase = "reveal";
  next.challenger = action.userId;
  next.turn = null;
  next.reveals = {};
  return next;
}

function applyReveal(state, action) {
  if (state.phase !== "reveal") return state;
  const userId = action.userId;
  if (!state.alive.includes(userId)) return state;
  if (state.reveals[userId] !== undefined) return state;
  const payload = action.payload;
  if (!payload || typeof payload !== "object") return state;
  const expected = state.diceCount[userId];
  if (!isDiceArray(payload.dice, expected)) return state;

  const next = cloneState(state);
  next.reveals[userId] = [...payload.dice];
  if (!next.alive.every((id) => next.reveals[id] !== undefined)) return next;

  const bid = next.bid;
  if (!bid) return state;
  let total = 0;
  for (const id of next.alive) total += countFace(next.reveals[id], bid.face);
  const bidStands = total >= bid.quantity;
  const challengerId = next.challenger;
  const bidderId = bid.userId;
  const loserId = bidStands ? challengerId : bidderId;
  const loserDice = Math.max(0, (next.diceCount[loserId] ?? 0) - 1);
  next.diceCount[loserId] = loserDice;

  let eliminated = null;
  if (loserDice <= 0) {
    eliminated = loserId;
    next.alive = next.alive.filter((id) => id !== loserId);
  }
  const winnerId = next.alive.length === 1 ? next.alive[0] : null;

  next.outcome = {
    round: next.round,
    bid: { ...bid },
    bidderId,
    challengerId,
    total,
    bidStands,
    loserId,
    loserDice,
    eliminated,
    winnerId,
  };
  next.loser = loserId;
  next.bid = null;
  next.challenger = null;
  next.turn = null;
  next.ready = {};
  next.firstBidder = null;

  if (winnerId !== null) {
    next.phase = "game-over";
    next.winner = winnerId;
  } else {
    next.phase = "rounds";
    next.round += 1;
    next.winner = null;
  }
  return next;
}

/**
 * Pure reducer: fold one action into `state` for the given session view.
 * `session` only needs `{ownerId, players:[{userId, staked}]}`. Unknown or
 * invalid actions return the original state reference unchanged.
 */
export function applyAction(state, action, session) {
  if (!state || !action || typeof action !== "object") return state;
  if (!session || !Array.isArray(session.players)) return state;
  switch (action.type) {
    case "start":
      return applyStart(state, action, session);
    case "ready":
      return applyReady(state, action, session);
    case "round":
      return applyRound(state, action, session);
    case "bid":
      return applyBid(state, action, session);
    case "challenge":
      return applyChallenge(state, action);
    case "reveal":
      return applyReveal(state, action);
    default:
      return state;
  }
}

/** Fold an ordered action log (`[{seq, userId, type, payload}]`) into state. */
export function reduceActions(actions, session) {
  let state = createInitialState();
  if (!Array.isArray(actions) || actions.length === 0) return state;
  const valid = actions.filter((action) => action && typeof action === "object");
  const hasSeq = valid.every((action) => Number.isFinite(action.seq));
  const ordered = hasSeq ? [...valid].sort((a, b) => a.seq - b.seq) : valid;
  for (const action of ordered) {
    state = applyAction(state, action, session);
  }
  return state;
}
