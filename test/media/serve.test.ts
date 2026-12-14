/**
 * `GET /media/:id` — the private-data boundary (`D-24`, `D-10`, `docs/02` §7).
 * Every failure mode is 404, never 403: the caller learns nothing about whether
 * the row exists. `?size=thumb` is the same route and the same authorization.
 */
import assert from "node:assert/strict";
import { readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import type { Db } from "../../src/server/db.js";
import { createHarness, png, webmAudio, type Harness, type TestUser } from "./helpers.js";

interface Seeded {
  h: Harness;
  alice: TestUser;
  bob: TestUser;
  carol: TestUser;
  conversationId: number;
  attachment: { id: number; url: string };
  messageId: number;
  path: string;
  bytes: Buffer;
  thumbPath: string;
  thumbBytes: Buffer;
}

/** Alice and Bob share a group; Carol does not. One photo is sent and claimed. */
async function seeded(): Promise<Seeded> {
  const h = await createHarness();
  const alice = h.user("alice");
  const bob = h.user("bob");
  const carol = h.user("carol");
  const conversationId = h.conversation("group", [alice.id, bob.id], "Lunch");

  const upload = await h.upload(alice, { kind: "photo", data: await png(640, 480) });
  assert.equal(upload.statusCode, 201, upload.body);
  const attachment = upload.json() as { id: number; url: string };
  const messageId = h.message(conversationId, alice.id, "a photo");
  h.claim(attachment.id, messageId);

  const row = h.db.get<{ storage_key: string }>(
    `SELECT storage_key FROM attachments WHERE id = ?`,
    attachment.id,
  );
  assert.ok(row);
  const thumbKey = h.app.media.thumbKeyOf(row.storage_key);
  const path = join(h.mediaDir, row.storage_key);
  const thumbPath = join(h.mediaDir, thumbKey);
  return {
    h,
    alice,
    bob,
    carol,
    conversationId,
    attachment,
    messageId,
    path,
    bytes: readFileSync(path),
    thumbPath,
    thumbBytes: readFileSync(thumbPath),
  };
}

function attachmentCount(db: Db): number {
  return db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM attachments`)?.n ?? 0;
}

test("a member gets the bytes with private, nosniff, immutable headers", async (t) => {
  const s = await seeded();
  t.after(() => s.h.close());

  const response = await s.h.inject(s.bob, { method: "GET", url: s.attachment.url });
  assert.equal(response.statusCode, 200);
  assert.equal(response.headers["content-type"], "image/webp");
  assert.equal(response.headers["x-content-type-options"], "nosniff");
  assert.equal(response.headers["cache-control"], "private, max-age=31536000, immutable");
  assert.equal(response.headers["content-disposition"], "inline");
  assert.equal(response.headers["accept-ranges"], "bytes");
  assert.equal(response.headers["content-length"], String(s.bytes.byteLength));
  assert.deepEqual(response.rawPayload, s.bytes);
});

test("a Range request answers 206 with that slice, and 416 past the end", async (t) => {
  const s = await seeded();
  t.after(() => s.h.close());
  const size = s.bytes.byteLength;

  const first = await s.h.inject(s.bob, {
    method: "GET",
    url: s.attachment.url,
    headers: { range: "bytes=0-9" },
  });
  assert.equal(first.statusCode, 206);
  assert.equal(first.headers["content-range"], `bytes 0-9/${size}`);
  assert.equal(first.headers["content-length"], "10");
  assert.deepEqual(first.rawPayload, s.bytes.subarray(0, 10));

  const suffix = await s.h.inject(s.bob, {
    method: "GET",
    url: s.attachment.url,
    headers: { range: "bytes=-16" },
  });
  assert.equal(suffix.statusCode, 206);
  assert.equal(suffix.headers["content-range"], `bytes ${size - 16}-${size - 1}/${size}`);
  assert.deepEqual(suffix.rawPayload, s.bytes.subarray(size - 16));

  const beyond = await s.h.inject(s.bob, {
    method: "GET",
    url: s.attachment.url,
    headers: { range: `bytes=${size}-` },
  });
  assert.equal(beyond.statusCode, 416);
  assert.equal(beyond.headers["content-range"], `bytes */${size}`);
});

test("?size=thumb serves the small variant with the same headers and Range", async (t) => {
  const s = await seeded();
  t.after(() => s.h.close());
  const url = `${s.attachment.url}?size=thumb`;

  const response = await s.h.inject(s.bob, { method: "GET", url });
  assert.equal(response.statusCode, 200);
  assert.equal(response.headers["content-type"], "image/webp");
  assert.equal(response.headers["x-content-type-options"], "nosniff");
  assert.equal(response.headers["cache-control"], "private, max-age=31536000, immutable");
  assert.equal(response.headers["content-disposition"], "inline");
  assert.equal(response.headers["accept-ranges"], "bytes");
  assert.equal(response.headers["content-length"], String(s.thumbBytes.byteLength));
  assert.deepEqual(response.rawPayload, s.thumbBytes);
  assert.ok(
    s.thumbBytes.byteLength < s.bytes.byteLength,
    "the thumbnail is the 320 px variant, not the original",
  );

  const ranged = await s.h.inject(s.bob, {
    method: "GET",
    url,
    headers: { range: "bytes=0-7" },
  });
  assert.equal(ranged.statusCode, 206);
  assert.equal(
    ranged.headers["content-range"],
    `bytes 0-7/${s.thumbBytes.byteLength}`,
  );
  assert.deepEqual(ranged.rawPayload, s.thumbBytes.subarray(0, 8));

  const outsider = await s.h.inject(s.carol, { method: "GET", url });
  assert.equal(outsider.statusCode, 404, "the thumbnail has the same membership check");

  const badSize = await s.h.inject(s.bob, { method: "GET", url: `${s.attachment.url}?size=full` });
  assert.equal(badSize.statusCode, 400);
});

test("?size=thumb 404s when there is no thumbnail to serve", async (t) => {
  const s = await seeded();
  t.after(() => s.h.close());

  // A voice note is never thumbnailed.
  const voice = await s.h.upload(s.alice, {
    kind: "voice",
    data: webmAudio(s.h.dir, 1),
    filename: "note.webm",
    contentType: "audio/webm",
  });
  assert.equal(voice.statusCode, 201, voice.body);
  const voiceAttachment = voice.json() as { id: number; url: string };
  const voiceMessage = s.h.message(s.conversationId, s.alice.id);
  s.h.claim(voiceAttachment.id, voiceMessage);

  const voiceThumb = await s.h.inject(s.bob, {
    method: "GET",
    url: `${voiceAttachment.url}?size=thumb`,
  });
  assert.equal(voiceThumb.statusCode, 404);

  // And a thumbnail file that vanished is a 404, not a 500.
  unlinkSync(s.thumbPath);
  const gone = await s.h.inject(s.bob, {
    method: "GET",
    url: `${s.attachment.url}?size=thumb`,
  });
  assert.equal(gone.statusCode, 404);
  assert.equal(
    (await s.h.inject(s.bob, { method: "GET", url: s.attachment.url })).statusCode,
    200,
    "the original is still servable",
  );
});

test("a non-member gets 404 and the bytes are never read", async (t) => {
  const s = await seeded();
  t.after(() => s.h.close());

  const response = await s.h.inject(s.carol, { method: "GET", url: s.attachment.url });
  assert.equal(response.statusCode, 404);
  assert.equal(response.json().error.code, "not_found");
  assert.equal(response.rawPayload.toString("latin1").includes("RIFF"), false);
});

test("a request with no session gets 401, not 404", async (t) => {
  const s = await seeded();
  t.after(() => s.h.close());

  const response = await s.h.inject(null, { method: "GET", url: s.attachment.url });
  assert.equal(response.statusCode, 401);
  assert.equal(response.json().error.code, "unauthenticated");
});

test("media of a soft-deleted message 404s for the author and for a member", async (t) => {
  const s = await seeded();
  t.after(() => s.h.close());

  assert.equal(
    (await s.h.inject(s.bob, { method: "GET", url: s.attachment.url })).statusCode,
    200,
  );
  s.h.db.run(`UPDATE messages SET deleted_at = ? WHERE id = ?`, Date.now(), s.messageId);

  for (const viewer of [s.alice, s.bob]) {
    const response = await s.h.inject(viewer, { method: "GET", url: s.attachment.url });
    assert.equal(response.statusCode, 404, `deleted media is hidden from ${viewer.handle}`);
  }
  const thumb = await s.h.inject(s.bob, {
    method: "GET",
    url: `${s.attachment.url}?size=thumb`,
  });
  assert.equal(thumb.statusCode, 404, "the thumbnail is hidden with its message");
});

test("an unclaimed draft 404s even for the account that uploaded it", async (t) => {
  const s = await seeded();
  t.after(() => s.h.close());

  const upload = await s.h.upload(s.alice, { kind: "photo", data: await png(40, 40) });
  assert.equal(upload.statusCode, 201);
  const draft = upload.json() as { url: string };
  const response = await s.h.inject(s.alice, { method: "GET", url: draft.url });
  assert.equal(response.statusCode, 404);
});

test("a channel attachment is readable by any registered user", async (t) => {
  const s = await seeded();
  t.after(() => s.h.close());

  const channelId = s.h.conversation("channel", [s.alice.id], "General");
  const upload = await s.h.upload(s.alice, { kind: "photo", data: await png(40, 40) });
  const attachment = upload.json() as { id: number; url: string };
  const messageId = s.h.message(channelId, s.alice.id, "hello channel");
  s.h.claim(attachment.id, messageId);

  const response = await s.h.inject(s.carol, { method: "GET", url: attachment.url });
  assert.equal(response.statusCode, 200, "channels are readable by every user (`D-29`)");
});

test("a row whose file is missing is a 404, not a 500", async (t) => {
  const s = await seeded();
  t.after(() => s.h.close());

  unlinkSync(s.path);
  const response = await s.h.inject(s.bob, { method: "GET", url: s.attachment.url });
  assert.equal(response.statusCode, 404);
  assert.equal(attachmentCount(s.h.db), 1, "serving never inserts rows");
});
