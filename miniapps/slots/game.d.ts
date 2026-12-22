export type SlotSymbol = "seven" | "bell" | "cherry" | "lemon";
export type Reels = [SlotSymbol, SlotSymbol, SlotSymbol];
export type RandomInt = (maxExclusive: number) => number;

export interface SpinPayload {
  stake: number;
  reels: Reels | SlotSymbol[];
  payout: number;
}

export interface SpinAction {
  seq?: number;
  userId?: number;
  type: "spin";
  payload: SpinPayload;
  at?: number;
}

export type SlotAction = SpinAction | { type: string; payload?: unknown; [key: string]: unknown };

export const SYMBOLS: readonly SlotSymbol[];
export const MAX_SPIN_STAKE: number;
export const DEFAULT_MAX_STAKE: number;

export function payoutFor(reels: readonly unknown[] | null | undefined, stake: number): number;
export function spinReels(randomInt?: RandomInt): Reels;
export function stakedIn(actions: readonly unknown[] | null | undefined): number;
export function totalWinnings(actions: readonly unknown[] | null | undefined): number;
export function canSpin(
  actions: readonly unknown[] | null | undefined,
  stake: number,
  maxStake: number,
): boolean;
