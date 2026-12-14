/**
 * `POST /api/uploads` — magic bytes only, caps enforced, voice normalised and
 * queued (`FR-17`, `FR-19`, `FR-21`, `NFR-9`).
 */
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import type { Db } from "../../src/server/db.js";
import {
  createHarness,
  durationlessWebmAudio,
  multipartBody,
  png,
  TINY_GIF,
  webmAudio,
  type TestUser,
} from "./helpers.js";

interface AttachmentRow {
  message_id: number | null;
  uploaded_by: number;
  kind: string;
  storage_key: string;
  mime: string;
  bytes: number;
  width: number | null;
  height: number | null;
  duration_ms: number | null;
}

function attachmentRow(db: Db, id: number): AttachmentRow {
  const row = db.get<AttachmentRow>(`SELECT * FROM attachments WHERE id = ?`, id);
  assert.ok(row, `attachment ${id} exists`);
  return row;
}

function attachmentCount(db: Db): number {
  return db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM attachments`)?.n ?? 0;
}

test("a photo is re-encoded, recorded as a draft and given a thumbnail", async (t) => {
  const h = await createHarness();
  t.after(() => h.close());
  const alice: TestUser = h.user("alice");

  // The file part arrives before the `kind` field: order must not matter.
  const response = await h.upload(alice, {
    kind: "photo",
    data: await png(800, 600),
    filename: "cat.png",
    contentType: "image/png",
    fileFirst: true,
  });
  assert.equal(response.statusCode, 201, response.body);
  const body = response.json();
  assert.equal(body.kind, "image");
  assert.equal(body.mime, "image/webp");
  assert.equal(body.width, 800);
  assert.equal(body.height, 600);
  assert.equal(body.durationMs, null);
  assert.equal(body.url, `/media/${body.id}`);

  const row = attachmentRow(h.db, body.id);
  assert.equal(row.message_id, null, "a draft is not claimed");
  assert.equal(row.uploaded_by, alice.id);
  assert.equal(row.kind, "image");
  assert.equal(row.mime, "image/webp");
  assert.equal(row.bytes, body.bytes);
  assert.ok(existsSync(join(h.mediaDir, row.storage_key)), "main file on disk");
  const thumbKey = row.storage_key.replace(/\.webp$/, ".thumb.webp");
  assert.ok(existsSync(join(h.mediaDir, thumbKey)), "thumbnail on disk");
});

test("a GIF keeps its kind and is stored as an animated WebP", async (t) => {
  const h = await createHarness();
  t.after(() => h.close());
  const alice = h.user("alice");

  const response = await h.upload(alice, {
    kind: "gif",
    data: TINY_GIF,
    filename: "wave.gif",
    contentType: "image/gif",
  });
  assert.equal(response.statusCode, 201, response.body);
  const body = response.json();
  assert.equal(body.kind, "gif");
  assert.equal(body.mime, "image/webp");
  assert.equal(attachmentRow(h.db, body.id).kind, "gif");
});

test("a text file named .png is refused by magic bytes", async (t) => {
  const h = await createHarness();
  t.after(() => h.close());
  const alice = h.user("alice");

  const response = await h.upload(alice, {
    kind: "photo",
    data: Buffer.from("this is not a picture, whatever the header says"),
    filename: "cat.png",
    contentType: "image/png",
  });
  assert.equal(response.statusCode, 415, response.body);
  assert.equal(response.json().error.code, "unsupported_media_type");
  assert.equal(attachmentCount(h.db), 0, "no row for a refused upload");
});

test("an SVG is refused even though it is an image to the browser", async (t) => {
  const h = await createHarness();
  t.after(() => h.close());
  const alice = h.user("alice");

  const response = await h.upload(alice, {
    kind: "photo",
    data: Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
    ),
    filename: "logo.svg",
    contentType: "image/svg+xml",
  });
  assert.equal(response.statusCode, 415, response.body);
  assert.equal(attachmentCount(h.db), 0);
});

test("a file over 25 MB is refused with 413 and stored nowhere", async (t) => {
  const h = await createHarness();
  t.after(() => h.close());
  const alice = h.user("alice");

  const response = await h.upload(alice, {
    kind: "photo",
    data: Buffer.alloc(26 * 1024 * 1024, 7),
    filename: "huge.png",
    contentType: "image/png",
  });
  assert.equal(response.statusCode, 413, response.body);
  assert.equal(response.json().error.code, "payload_too_large");
  assert.equal(attachmentCount(h.db), 0);
  assert.deepEqual(readdirSync(h.mediaDir), [], "nothing written to the media dir");
});

test("a voice note is transcoded to Opus and queued for transcription", async (t) => {
  const h = await createHarness();
  t.after(() => h.close());
  const alice = h.user("alice");

  const response = await h.upload(alice, {
    kind: "voice",
    data: webmAudio(h.dir, 1),
    filename: "note.webm",
    contentType: "audio/webm",
  });
  assert.equal(response.statusCode, 201, response.body);
  const body = response.json();
  assert.equal(body.kind, "voice");
  assert.equal(body.mime, "audio/ogg");
  assert.equal(body.width, null);
  assert.equal(body.height, null);
  assert.ok(
    body.durationMs >= 900 && body.durationMs <= 1_300,
    `duration is read from ffprobe (${body.durationMs})`,
  );

  const row = attachmentRow(h.db, body.id);
  assert.equal(row.kind, "voice");
  assert.equal(row.mime, "audio/ogg");
  assert.equal(row.duration_ms, body.durationMs);
  assert.match(row.storage_key, /^\d{6}\/[0-9a-f-]{36}\.ogg$/);
  const stored = readFileSync(join(h.mediaDir, row.storage_key));
  assert.equal(stored.subarray(0, 4).toString("latin1"), "OggS", "the file is an Ogg stream");

  const transcription = h.db.get<{ status: string; attempts: number }>(
    `SELECT status, attempts FROM transcriptions WHERE attachment_id = ?`,
    body.id,
  );
  assert.equal(transcription?.status, "pending");
  assert.equal(transcription?.attempts, 0);
  assert.deepEqual(readdirSync(join(h.dir, "tmp")), [], "the raw upload is deleted");
});

test("a durationless MediaRecorder WebM takes its duration from the audio packets", async (t) => {
  const h = await createHarness();
  t.after(() => h.close());
  const alice = h.user("alice");

  // `durationlessWebmAudio` fails the fixture check if ffprobe reports a
  // container duration, so this test really exercises the packet fallback.
  const response = await h.upload(alice, {
    kind: "voice",
    data: durationlessWebmAudio(h.dir, 3),
    filename: "note.webm",
    contentType: "audio/webm",
  });
  assert.equal(response.statusCode, 201, response.body);
  const body = response.json();
  assert.equal(body.kind, "voice");
  assert.equal(body.mime, "audio/ogg");
  assert.ok(
    body.durationMs >= 2_900 && body.durationMs <= 3_200,
    `durationMs is sane for a 3 s note (${body.durationMs})`,
  );
  assert.equal(attachmentRow(h.db, body.id).duration_ms, body.durationMs);
  assert.equal(
    h.db.get<{ status: string }>(
      `SELECT status FROM transcriptions WHERE attachment_id = ?`,
      body.id,
    )?.status,
    "pending",
    "a durationless note is still queued",
  );
  assert.deepEqual(readdirSync(join(h.dir, "tmp")), [], "temp files are cleaned up");
});

test("a voice note longer than ten minutes is refused", async (t) => {
  const h = await createHarness();
  t.after(() => h.close());
  const alice = h.user("alice");

  const response = await h.upload(alice, {
    kind: "voice",
    data: webmAudio(h.dir, 601),
    filename: "lecture.webm",
    contentType: "audio/webm",
  });
  assert.equal(response.statusCode, 413, response.body);
  assert.equal(response.json().error.code, "voice_too_long");
  assert.equal(attachmentCount(h.db), 0);
  assert.equal(
    h.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM transcriptions`)?.n,
    0,
    "nothing is queued for a refused note",
  );
  assert.deepEqual(readdirSync(join(h.dir, "tmp")), [], "temp files are cleaned up");
});

test("an upload without a session is refused", async (t) => {
  const h = await createHarness();
  t.after(() => h.close());

  const { body, contentType } = multipartBody({ kind: "photo", data: TINY_GIF });
  const response = await h.inject(null, {
    method: "POST",
    url: "/api/uploads",
    headers: { "content-type": contentType },
    payload: body,
  });
  assert.equal(response.statusCode, 401);
  assert.equal(response.json().error.code, "unauthenticated");
});

test("an unknown kind is refused before any byte is stored", async (t) => {
  const h = await createHarness();
  t.after(() => h.close());
  const alice = h.user("alice");

  const response = await h.upload(alice, {
    kind: "video",
    data: await png(10, 10),
  });
  assert.equal(response.statusCode, 400, response.body);
  assert.equal(response.json().error.code, "invalid_kind");
  assert.equal(attachmentCount(h.db), 0);
});
