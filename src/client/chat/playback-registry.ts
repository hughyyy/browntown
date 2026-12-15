/**
 * One voice note at a time (`FR-20`): starting playback pauses whichever note
 * was playing. Each player registers the callback that pauses it.
 */
type PauseSelf = () => void;

const active = new Map<number, PauseSelf>();

/** Pauses every other note, then registers this one. */
export function claimPlayback(attachmentId: number, pauseSelf: PauseSelf): void {
  for (const [id, pause] of active) {
    if (id !== attachmentId) pause();
  }
  active.set(attachmentId, pauseSelf);
}

/** Drops this note's registration when it unmounts. */
export function releasePlayback(attachmentId: number, pauseSelf: PauseSelf): void {
  if (active.get(attachmentId) === pauseSelf) active.delete(attachmentId);
}

/** Pauses every live note, e.g. when read-aloud starts. */
export function pauseAllPlayback(): void {
  for (const pause of active.values()) pause();
}
