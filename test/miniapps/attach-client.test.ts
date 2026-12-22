import assert from "node:assert/strict";
import test from "node:test";
import { isDeepFryableDraft, swapDraftAttachment } from "../../src/client/chat/draft-swap.js";
import {
  attachmentIdFromInput,
  attachGateFailure,
  MAX_ATTACH_BYTES,
  uploadAttachedImage,
  validateAttachBlob,
} from "../../src/client/miniapps/attach.js";
import {
  materializeImageDataUrl,
  MAX_LAUNCH_IMAGE_BYTES,
} from "../../src/client/miniapps/launch-image.js";

const PNG_HEAD = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const JPEG_HEAD = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]);
const WEBP_HEAD = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50,
]);

interface TestDraft {
  id: number;
  kind: "image" | "gif" | "voice";
  mime: string;
  bytes: number;
  width: number | null;
  height: number | null;
  durationMs: number | null;
  url: string;
  localUrl?: string | null;
}

function draft(overrides: Partial<TestDraft> = {}): TestDraft {
  return {
    id: overrides.id ?? 1,
    kind: overrides.kind ?? "image",
    mime: overrides.mime ?? "image/webp",
    bytes: overrides.bytes ?? 10,
    width: overrides.width ?? 10,
    height: overrides.height ?? 10,
    durationMs: overrides.durationMs ?? null,
    url: overrides.url ?? `/media/${overrides.id ?? 1}`,
    localUrl: overrides.localUrl ?? null,
  };
}

test("attach gate requires the permission and an open session", () => {
  assert.deepEqual(attachGateFailure(false, "open"), {
    code: "forbidden",
    message: 'The app does not have the "attach" permission.',
  });
  for (const status of ["settled", "cancelled", "abandoned"] as const) {
    assert.equal(attachGateFailure(true, status)?.code, "session_closed");
  }
  assert.equal(attachGateFailure(true, "open"), null);
});

test("validateAttachBlob accepts JPEG/PNG/WebP images and rejects everything else", async () => {
  for (const [mime, bytes] of [
    ["image/png", PNG_HEAD],
    ["image/jpeg", JPEG_HEAD],
    ["image/webp", WEBP_HEAD],
  ] as const) {
    const blob = new Blob([bytes], { type: mime });
    const result = await validateAttachBlob(blob);
    assert.equal(result.ok, true, `${mime}: ${JSON.stringify(result)}`);
    if (result.ok) assert.equal(result.mime, mime);
  }

  assert.equal((await validateAttachBlob("not a blob")).ok, false);
  assert.equal(
    (await validateAttachBlob(new Blob([PNG_HEAD], { type: "text/plain" }))).ok,
    false,
  );
  assert.equal(
    (await validateAttachBlob(new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" }))).ok,
    false,
    "magic bytes must be a real PNG",
  );
  assert.equal(
    (await validateAttachBlob(new Blob([new Uint8Array([0xff, 0xd8, 0xff])], { type: "image/webp" })))
      .ok,
    false,
    "a JPEG behind a WebP MIME is refused",
  );
  assert.equal(
    (await validateAttachBlob(new Blob([], { type: "image/png" }))).ok,
    false,
  );
  const tooBig = new Blob([new Uint8Array(MAX_ATTACH_BYTES + 1)], { type: "image/png" });
  const oversize = await validateAttachBlob(tooBig);
  assert.equal(oversize.ok, false);
  if (!oversize.ok) assert.equal(oversize.code, "payload_too_large");
});

test("uploadAttachedImage uploads through kind=photo and returns the attachment", async () => {
  const seen: { blob: Blob; kind: string }[] = [];
  const uploaded = draft({ id: 77, url: "/media/77", mime: "image/webp" });
  const blob = new Blob([PNG_HEAD], { type: "image/png" });
  const result = await uploadAttachedImage(blob, async (input, kind) => {
    seen.push({ blob: input, kind });
    return uploaded;
  });
  assert.equal(seen.length, 1);
  assert.equal(seen[0]?.blob, blob);
  assert.equal(seen[0]?.kind, "photo");
  assert.equal(result.id, 77);
  assert.equal(result.url, "/media/77");
});

test("attachmentIdFromInput only reads a positive integer attachmentId", () => {
  assert.equal(attachmentIdFromInput({ attachmentId: 5 }), 5);
  assert.equal(attachmentIdFromInput({ attachmentId: "5" }), null);
  assert.equal(attachmentIdFromInput({ attachmentId: 0 }), null);
  assert.equal(attachmentIdFromInput({ attachmentId: 1.5 }), null);
  assert.equal(attachmentIdFromInput([5]), null);
  assert.equal(attachmentIdFromInput(null), null);
  assert.equal(attachmentIdFromInput("5"), null);
});

test("materializeImageDataUrl accepts small image blobs only", async () => {
  const png = new Blob([PNG_HEAD], { type: "image/png" });
  const dataUrl = await materializeImageDataUrl(png);
  assert.ok(dataUrl !== null);
  assert.match(dataUrl ?? "", /^data:image\/png;base64,/);
  const decoded = Buffer.from((dataUrl ?? "").split(",", 2)[1] ?? "", "base64");
  assert.deepEqual(new Uint8Array(decoded), PNG_HEAD);

  assert.equal(await materializeImageDataUrl(new Blob(["x"], { type: "text/plain" })), null);
  assert.equal(await materializeImageDataUrl(new Blob([], { type: "image/png" })), null);
  assert.equal(await materializeImageDataUrl("not a blob"), null);
  const oversized = new Blob([new Uint8Array(MAX_LAUNCH_IMAGE_BYTES + 1)], {
    type: "image/png",
  });
  assert.equal(await materializeImageDataUrl(oversized), null);
  // Base64 inflation means a 6.3 MB image exceeds the 8 MB data-URL cap.
  const expanded = new Blob([new Uint8Array(6.3 * 1024 * 1024)], { type: "image/png" });
  assert.equal(await materializeImageDataUrl(expanded), null);
});

test("swapDraftAttachment replaces the source in place or appends when absent", () => {
  const first = draft({ id: 1 });
  const source = draft({ id: 2, kind: "gif" });
  const third = draft({ id: 3 });
  const incoming = draft({ id: 9, url: "/media/9" });

  const replaced = swapDraftAttachment([first, source, third], 2, incoming, "blob:new");
  assert.equal(replaced.replaced, true);
  assert.equal(replaced.removed?.id, 2);
  assert.deepEqual(
    replaced.drafts.map((entry) => entry.id),
    [1, 9, 3],
  );
  assert.equal(replaced.drafts[1]?.localUrl, "blob:new");

  const appended = swapDraftAttachment([first, source, third], 99, incoming, "blob:new");
  assert.equal(appended.replaced, false);
  assert.equal(appended.removed, null);
  assert.deepEqual(
    appended.drafts.map((entry) => entry.id),
    [1, 2, 3, 9],
  );

  const noSource = swapDraftAttachment([first], null, incoming, null);
  assert.deepEqual(
    noSource.drafts.map((entry) => entry.id),
    [1, 9],
  );
  assert.equal(noSource.drafts[1]?.localUrl, null);

  assert.equal(isDeepFryableDraft(draft({ kind: "image" })), true);
  assert.equal(isDeepFryableDraft(draft({ kind: "gif" })), false);
  assert.equal(isDeepFryableDraft(draft({ kind: "voice" })), false);
});
