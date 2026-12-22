/**
 * Pure composer draft-list helpers (`docs/12-deepfry.md` §4.3, `FR-79`/`FR-84`).
 *
 * When the deep-fry app hands an attachment back, the source draft is replaced
 * in place (or the returned attachment is appended when the source is gone);
 * every other draft and the caption in the textarea are untouched.
 */
export interface DraftLike {
  id: number;
  kind: string;
  localUrl?: string | null;
}

export interface DraftSwapResult<T extends DraftLike> {
  drafts: T[];
  replaced: boolean;
  removed: T | null;
}

/** Only still-image drafts offer Deep fry; GIFs and voice notes do not. */
export function isDeepFryableDraft(draft: Pick<DraftLike, "kind">): boolean {
  return draft.kind === "image";
}

export function swapDraftAttachment<T extends DraftLike>(
  drafts: readonly T[],
  sourceId: number | null,
  incoming: T,
  localUrl: string | null,
): DraftSwapResult<T> {
  const nextDraft = { ...incoming, localUrl };
  const index =
    sourceId === null ? -1 : drafts.findIndex((draft) => draft.id === sourceId);
  if (index === -1) {
    return { drafts: [...drafts, nextDraft], replaced: false, removed: null };
  }
  const next = [...drafts];
  const removed = drafts[index] ?? null;
  next[index] = nextDraft;
  return { drafts: next, replaced: true, removed };
}
