export type LiarsDicePhase = "lobby" | "rounds" | "bidding" | "reveal" | "game-over";

export declare const PHASES: readonly LiarsDicePhase[];
export declare const STARTING_DICE: number;
export declare const MIN_PLAYERS: number;

export interface LiarsDiceSessionPlayer {
  userId: number;
  staked: number;
}

export interface LiarsDiceSession {
  ownerId: number;
  players: readonly LiarsDiceSessionPlayer[];
  pot?: number;
  [key: string]: unknown;
}

export interface LiarsDiceAction {
  seq?: number;
  userId: number;
  type: string;
  payload?: unknown;
  at?: number;
}

export interface LiarsDiceBid {
  quantity: number;
  face: number;
  userId?: number;
}

export interface LiarsDiceBidWithBidder {
  userId: number;
  quantity: number;
  face: number;
}

export interface LiarsDiceOutcome {
  round: number;
  bid: LiarsDiceBidWithBidder;
  bidderId: number;
  challengerId: number;
  total: number;
  bidStands: boolean;
  loserId: number;
  loserDice: number;
  eliminated: number | null;
  winnerId: number | null;
}

export interface LiarsDiceState {
  phase: LiarsDicePhase;
  round: number;
  players: number[];
  alive: number[];
  diceCount: Record<number, number>;
  ready: Record<number, boolean>;
  turn: number | null;
  firstBidder: number | null;
  bid: LiarsDiceBidWithBidder | null;
  challenger: number | null;
  reveals: Record<number, number[]>;
  outcome: LiarsDiceOutcome | null;
  loser: number | null;
  winner: number | null;
}

export declare function createInitialState(): LiarsDiceState;
export declare function applyAction(
  state: LiarsDiceState,
  action: LiarsDiceAction,
  session: LiarsDiceSession,
): LiarsDiceState;
export declare function reduceActions(
  actions: readonly LiarsDiceAction[],
  session: LiarsDiceSession,
): LiarsDiceState;
export declare function isValidBid(
  previousBid: LiarsDiceBid | null | undefined,
  nextBid: { quantity: unknown; face: unknown },
): boolean;
export declare function nextAliveAfter(
  players: readonly number[],
  alive: readonly number[],
  userId: number,
): number | null;
export declare function allReady(state: LiarsDiceState): boolean;
export declare function currentTurn(state: LiarsDiceState): number | null;
export declare function countFace(dice: readonly number[], face: number): number;
