export type PocketColor = "red" | "black" | "green";
export type BetKind = "red" | "black" | "number";
export type GamePhase = "betting" | "spinning" | "result";

export interface Bet {
  kind: BetKind;
  number?: number;
  amount: number;
}

export interface PlacedBet extends Bet {
  userId: number;
}

export interface Payout {
  userId: number;
  amount: number;
}

export interface GameAction {
  seq?: number;
  userId?: number;
  type: string;
  payload?: unknown;
  at?: number;
}

export interface GameState {
  phase: GamePhase;
  endsAt: number;
  round: number;
  number?: number;
}

export interface GameView {
  phase: GamePhase | null;
  endsAt: number | null;
  number: number | null;
  spinSeq: number | null;
  bets: PlacedBet[];
  remainingMs: number;
}

export const ROUND: number;
export const BETTING_MS: number;
export const SPIN_MS: number;
export const RESULT_MS: number;
export const RED_NUMBERS: readonly number[];
export const WHEEL_ORDER: readonly number[];

export function isValidNumber(value: unknown): value is number;
export function colorOf(number: number): PocketColor;
export function wheelAngle(number: number, turns?: number): number;
export function normalizeBet(payload: unknown): Bet | null;
export function betsFromActions(actions: readonly GameAction[] | null | undefined): PlacedBet[];
export function betsForSpin(actions: readonly GameAction[] | null | undefined): PlacedBet[];
export function payoutFor(bet: Bet | PlacedBet | null | undefined, winningNumber: number): number;
export function computePayouts(
  bets: readonly (Bet & { userId?: number })[] | null | undefined,
  winningNumber: number,
): Payout[];
export function winningNumberFromActions(
  actions: readonly GameAction[] | null | undefined,
): number | null;
export function parseGameState(blob: unknown): GameState | null;
export function createBettingState(now: number): GameState;
export function createSpinningState(now: number, number: number): GameState;
export function createResultState(now: number, number: number): GameState;
export function deriveGame(
  actions: readonly GameAction[] | null | undefined,
  stateBlob: unknown,
  now?: number,
): GameView;
