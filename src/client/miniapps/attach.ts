/**
 * Client-side rules for the bridge `attach` method (`docs/09-miniapps.md` §15,
 * `docs/12-deepfry.md` §4.1, `FR-85`).
 *
 * The host never forwards an app's blob unchecked: the type and magic bytes
 * are verified here (JPEG/PNG/WebP, ≤8 MB) and the existing `POST /api/uploads`
 * pipeline (`kind=photo`) revalidates and re-encodes everything on the server.
 */
export type AttachSessionStatus = "open" | "settled" | "cancelled" | "abandoned";

export const MAX_ATTACH_BYTES = 8 * 1024 * 1024;

const ATTACH_MIME = ["image/jpeg", "image/png", "image/webp"] as const;
export type AttachImageMime = (typeof ATTACH_MIME)[number];

export interface AttachGateFailure {
  code: "forbidden" | "session_closed";
  message: string;
}

/** Permission/session gate applied before any upload happens. */
export function attachGateFailure(
  hasAttachPermission: boolean,
  sessionStatus: AttachSessionStatus,
): AttachGateFailure | null {
  if (!hasAttachPermission) {
    return {
      code: "forbidden",
      message: 'The app does not have the "attach" permission.',
    };
  }
  if (sessionStatus !== "open") {
    return { code: "session_closed", message: "This session is closed." };
  }
  return null;
}

export type AttachBlobResult =
  | { ok: true; blob: Blob; mime: AttachImageMime }
  | { ok: false; code: "validation" | "payload_too_large"; message: string };

function matchesSignature(bytes: Uint8Array, mime: AttachImageMime): boolean {
  if (mime === "image/jpeg") {
    return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  }
  if (mime === "image/png") {
    return (
      bytes.length >= 8 &&
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47 &&
      bytes[4] === 0x0d &&
      bytes[5] === 0x0a &&
      bytes[6] === 0x1a &&
      bytes[7] === 0x0a
    );
  }
  return (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  );
}

/** Validates the blob an app hands to `attach`: JPEG/PNG/WebP, 1 B…8 MB. */
export async function validateAttachBlob(value: unknown): Promise<AttachBlobResult> {
  if (!(value instanceof Blob)) {
    return { ok: false, code: "validation", message: "blob must be an image Blob." };
  }
  const rawMime = (value.type || "").split(";")[0]?.trim().toLowerCase() ?? "";
  if (!(ATTACH_MIME as readonly string[]).includes(rawMime)) {
    return {
      ok: false,
      code: "validation",
      message: "blob must be a JPEG, PNG or WebP image.",
    };
  }
  const mime = rawMime as AttachImageMime;
  if (value.size <= 0) {
    return { ok: false, code: "validation", message: "blob is empty." };
  }
  if (value.size > MAX_ATTACH_BYTES) {
    return {
      ok: false,
      code: "payload_too_large",
      message: "blob must be at most 8 MB.",
    };
  }
  const head = new Uint8Array(await value.slice(0, 12).arrayBuffer());
  if (!matchesSignature(head, mime)) {
    return {
      ok: false,
      code: "validation",
      message: "blob is not a valid JPEG, PNG or WebP image.",
    };
  }
  return { ok: true, blob: value, mime };
}

export type PhotoUploader<T extends { id: number }> = (
  blob: Blob,
  kind: "photo",
) => Promise<T>;

/** Uploads the validated image through the normal photo pipeline. */
export async function uploadAttachedImage<T extends { id: number }>(
  blob: Blob,
  upload: PhotoUploader<T>,
): Promise<T> {
  return upload(blob, "photo");
}

/** Reads the launch input's `attachmentId` when it is a positive integer. */
export function attachmentIdFromInput(input: unknown): number | null {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return null;
  const value = (input as Record<string, unknown>).attachmentId;
  return typeof value === "number" && Number.isInteger(value) && value > 0
    ? value
    : null;
}
