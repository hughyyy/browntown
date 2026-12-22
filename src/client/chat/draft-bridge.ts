/**
 * Small client-side registry connecting the open mini-app bridge host to the
 * chat composer's draft tray (`docs/12-deepfry.md` §3.3, §4.1, §4.3).
 *
 * - `getDraftLocalBlob` returns the picked file's local Blob for a draft (when
 *   still held by the composer) so the host can materialise `imageDataUrl`
 *   without a server round trip.
 * - `fetchDraftPreview` falls back to `GET /api/uploads/:id/preview` after a
 *   reload or when the local blob is absent/too big.
 * - `applyDraftAttachment` swaps (or appends) the attachment returned by
 *   `attach` into the composer's tray.
 */
import type { DraftAttachment } from "./types";

export interface ComposerDraftHost {
  conversationId(): number;
  blobOf(attachmentId: number): Blob | null;
  localUrlOf(attachmentId: number): string | null;
  applyAttachment(
    sourceId: number | null,
    attachment: DraftAttachment,
    blob: Blob | null,
  ): void;
}

let currentHost: ComposerDraftHost | null = null;

export function registerComposerDraftHost(host: ComposerDraftHost): () => void {
  currentHost = host;
  return () => {
    if (currentHost === host) currentHost = null;
  };
}

function hostFor(conversationId: number): ComposerDraftHost | null {
  const host = currentHost;
  if (host === null || host.conversationId() !== conversationId) return null;
  return host;
}

/** The composer's local Blob for one draft, or null when unavailable. */
export async function getDraftLocalBlob(
  conversationId: number,
  attachmentId: number,
): Promise<Blob | null> {
  const host = hostFor(conversationId);
  if (host === null) return null;
  const stored = host.blobOf(attachmentId);
  if (stored !== null) return stored;
  const localUrl = host.localUrlOf(attachmentId);
  if (localUrl !== null && localUrl.startsWith("blob:")) {
    try {
      const response = await fetch(localUrl);
      if (response.ok) return await response.blob();
    } catch {
      // Fall through to the preview endpoint.
    }
  }
  return null;
}

/** Fetches the uploader's own unclaimed draft image from the server. */
export async function fetchDraftPreview(attachmentId: number): Promise<Blob | null> {
  try {
    const response = await fetch(`/api/uploads/${attachmentId}/preview`, {
      credentials: "include",
    });
    if (!response.ok) return null;
    return await response.blob();
  } catch {
    return null;
  }
}

/** Applies `attach`'s returned attachment to the composer; false if unmounted. */
export function applyDraftAttachment(
  conversationId: number,
  sourceId: number | null,
  attachment: DraftAttachment,
  blob: Blob | null,
): boolean {
  const host = hostFor(conversationId);
  if (host === null) return false;
  host.applyAttachment(sourceId, attachment, blob);
  return true;
}
