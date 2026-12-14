/**
 * Transcript visibility (`FR-22`, `D-26`).
 *
 * Three modes, one per-message toggle, and the 10 s reveal after a note ends or
 * pauses. The toggle wins for that message until the page reloads; the mode
 * only supplies the default. Playback state lives here so the player and the
 * transcript agree without threading props through the message pane.
 */
import { reactive } from "vue";
import type { TranscriptMode } from "../../shared/types";

const playing = reactive<Record<number, boolean>>({});
const revealedUntil = reactive<Record<number, number>>({});
/** Per-message override: true = show, false = hide, absent = follow the mode. */
const overrides = reactive<Record<number, boolean | undefined>>({});

/** How long the transcript stays visible after a pause or the end (`D-26`). */
export const REVEAL_AFTER_PLAYBACK_MS = 10_000;

export function setPlaying(attachmentId: number, value: boolean): void {
  playing[attachmentId] = value;
  if (value) {
    revealedUntil[attachmentId] = 0;
  } else {
    revealedUntil[attachmentId] = Date.now() + REVEAL_AFTER_PLAYBACK_MS;
  }
}

export function isPlaying(attachmentId: number): boolean {
  return playing[attachmentId] === true;
}

/** Whether the mode alone would show this note's transcript right now. */
export function modeShows(
  mode: TranscriptMode,
  attachmentId: number,
  now: number,
): boolean {
  if (mode === "below") return true;
  if (mode === "hidden") return false;
  if (playing[attachmentId] === true) return true;
  return now < (revealedUntil[attachmentId] ?? 0);
}

/** The toggle's current state, and the resulting visibility. */
export function transcriptShown(
  mode: TranscriptMode,
  attachmentId: number,
  now: number,
): boolean {
  const override = overrides[attachmentId];
  return override === undefined ? modeShows(mode, attachmentId, now) : override;
}

/** Flips the per-message override to the opposite of what is on screen now. */
export function toggleTranscript(
  mode: TranscriptMode,
  attachmentId: number,
  now: number,
): boolean {
  const next = !transcriptShown(mode, attachmentId, now);
  overrides[attachmentId] = next;
  return next;
}

/** The toggle's pressed state: true only when the reader has overridden the mode. */
export function hasOverride(attachmentId: number): boolean {
  return overrides[attachmentId] !== undefined;
}
