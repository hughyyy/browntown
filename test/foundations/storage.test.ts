/**
 * The image storage contract: WebP re-encode, EXIF stripped, sized variants,
 * magic-byte rejection, and a storage key that cannot escape MEDIA_DIR.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Readable } from "node:stream";
import test from "node:test";
import sharp from "sharp";
import { createMediaStore, ImageRejectedError } from "../../src/server/media/storage.js";

const PNG_800x600 = () =>
  sharp({ create: { width: 800, height: 600, channels: 3, background: "#3366cc" } })
    .png()
    .toBuffer();

async function readAll(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

test("putImage re-encodes to WebP with a thumbnail", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "browntown-media-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = createMediaStore({ dir });

  const stored = await store.putImage(await PNG_800x600(), "photo");
  assert.match(stored.key, /^\d{6}\/[0-9a-f-]{36}\.webp$/);
  assert.equal(stored.mime, "image/webp");
  assert.equal(stored.width, 800);
  assert.equal(stored.height, 600);
  assert.ok(stored.thumbKey, "photo has a thumbnail");
  assert.notEqual(stored.thumbKey, stored.key);

  const main = await store.openMedia(stored.key);
  assert.ok(main, "openMedia finds the file it wrote");
  assert.equal(main.mime, "image/webp");
  assert.equal(main.size, stored.bytes);
  const bytes = await readAll(main.stream);
  const meta = await sharp(bytes).metadata();
  assert.equal(meta.format, "webp");
  assert.equal(meta.width, 800);

  const thumb = await store.openMedia(stored.thumbKey as string);
  assert.ok(thumb);
  const thumbMeta = await sharp(await readAll(thumb.stream)).metadata();
  assert.equal(thumbMeta.width, 320);
  assert.equal(thumbMeta.height, 240);
});

test("putImage strips EXIF", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "browntown-exif-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = createMediaStore({ dir });

  const jpeg = await sharp({ create: { width: 64, height: 48, channels: 3, background: "#cc3366" } })
    .jpeg()
    .withExif({ IFD0: { Make: "BrownTownTest", Model: "W0" } })
    .toBuffer();
  const source = await sharp(jpeg).metadata();
  assert.ok(source.exif && source.exif.length > 0, "fixture carries EXIF");

  const stored = await store.putImage(jpeg, "photo");
  const media = await store.openMedia(stored.key);
  assert.ok(media);
  const meta = await sharp(await readAll(media.stream)).metadata();
  assert.equal(meta.exif, undefined, "stored image carries no EXIF");
});

test("avatars are 256 px with a 64 px variant", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "browntown-avatar-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = createMediaStore({ dir });

  const stored = await store.putImage(await PNG_800x600(), "avatar");
  assert.equal(stored.width, 256);
  assert.equal(stored.height, 256);
  const thumb = await store.openMedia(stored.thumbKey as string);
  assert.ok(thumb);
  const meta = await sharp(await readAll(thumb.stream)).metadata();
  assert.deepEqual([meta.width, meta.height], [64, 64]);
});

test("non-image input and SVG are rejected", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "browntown-reject-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = createMediaStore({ dir });

  await assert.rejects(
    store.putImage(Buffer.from("plain text, not pixels"), "photo"),
    ImageRejectedError,
  );
  await assert.rejects(
    store.putImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><rect/></svg>'), "photo"),
    ImageRejectedError,
  );
});

test("openMedia refuses keys outside MEDIA_DIR", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "browntown-traversal-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = createMediaStore({ dir });

  assert.equal(await store.openMedia("../package.json"), null);
  assert.equal(await store.openMedia("/etc/passwd"), null);
  assert.equal(await store.openMedia("202612/missing.webp"), null);
  assert.equal(await store.openMedia("202612/not-an-image.exe"), null);
});
