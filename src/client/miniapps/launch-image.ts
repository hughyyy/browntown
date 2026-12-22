/**
 * Materialises `ctx.launch.imageDataUrl` for draft-editing apps
 * (`docs/09-miniapps.md` §15, `docs/12-deepfry.md` §4.1, `FR-85`).
 *
 * Only an image MIME is accepted, and both the blob and the resulting data URL
 * are capped at 8 MB. The iframe still receives no cookies and no network: the
 * host reads the draft and passes the bytes in the launch context.
 */
export const MAX_LAUNCH_IMAGE_BYTES = 8 * 1024 * 1024;

const IMAGE_MIME = /^image\/[a-z0-9.+-]+$/i;

function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const slice = bytes.subarray(offset, offset + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export async function blobToDataUrl(blob: Blob): Promise<string> {
  const mime = (blob.type || "application/octet-stream").split(";")[0]?.trim().toLowerCase();
  const bytes = new Uint8Array(await blob.arrayBuffer());
  return `data:${mime || "application/octet-stream"};base64,${bytesToBase64(bytes)}`;
}

/**
 * Returns a `data:image/...;base64,...` URL when `value` is a non-empty image
 * blob whose data URL fits in 8 MB; otherwise `null` (the launch omits it).
 */
export async function materializeImageDataUrl(value: unknown): Promise<string | null> {
  if (!(value instanceof Blob)) return null;
  const mime = (value.type || "").split(";")[0]?.trim().toLowerCase() ?? "";
  if (!IMAGE_MIME.test(mime)) return null;
  if (value.size <= 0 || value.size > MAX_LAUNCH_IMAGE_BYTES) return null;
  const dataUrl = await blobToDataUrl(value);
  if (dataUrl.length > MAX_LAUNCH_IMAGE_BYTES) return null;
  return dataUrl;
}
