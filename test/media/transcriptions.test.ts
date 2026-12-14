/**
 * `POST /api/attachments/:id/transcription/retry` (`FR-21`): members of the
 * conversation may requeue a *failed* job; nothing else moves.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createHarness, webmAudio } from "./helpers.js";

/** Alice and Bob share a group; a voice note is sent and claimed. */
async function voiceNote() {
  const h = await createHarness();
  const alice = h.user("alice");
  const bob = h.user("bob");
  const carol = h.user("carol");
  const conversationId = h.conversation("group", [alice.id, bob.id], "Lunch");

  const upload = await h.upload(alice, {
    kind: "voice",
    data: webmAudio(h.dir, 1),
    filename: "note.webm",
    contentType: "audio/webm",
  });
  assert.equal(upload.statusCode, 201, upload.body);
  const attachment = upload.json() as { id: number };
  const messageId = h.message(conversationId, alice.id, "listen");
  h.claim(attachment.id, messageId);
  return { h, alice, bob, carol, attachment };
}

test("a failed transcription is requeued with a cleared attempt count", async (t) => {
  const { h, bob, attachment } = await voiceNote();
  t.after(() => h.close());
  h.db.run(
    `UPDATE transcriptions SET status = 'failed', attempts = 3, error = 'whisper crashed',
       started_at = 1, finished_at = 2 WHERE attachment_id = ?`,
    attachment.id,
  );

  const response = await h.inject(bob, {
    method: "POST",
    url: `/api/attachments/${attachment.id}/transcription/retry`,
  });
  assert.equal(response.statusCode, 200, response.body);
  assert.deepEqual(response.json(), {
    attachmentId: attachment.id,
    status: "pending",
    attempts: 0,
  });

  const row = h.db.get<{
    status: string;
    attempts: number;
    error: string | null;
    started_at: number | null;
    finished_at: number | null;
  }>(`SELECT status, attempts, error, started_at, finished_at FROM transcriptions WHERE attachment_id = ?`, attachment.id);
  assert.deepEqual(row, {
    status: "pending",
    attempts: 0,
    error: null,
    started_at: null,
    finished_at: null,
  });
});

test("a job that has not failed cannot be retried", async (t) => {
  const { h, alice, attachment } = await voiceNote();
  t.after(() => h.close());

  const response = await h.inject(alice, {
    method: "POST",
    url: `/api/attachments/${attachment.id}/transcription/retry`,
  });
  assert.equal(response.statusCode, 409);
  assert.equal(response.json().error.code, "transcription_not_failed");
});

test("a non-member cannot retry, and learns nothing about the attachment", async (t) => {
  const { h, carol, attachment } = await voiceNote();
  t.after(() => h.close());
  h.db.run(`UPDATE transcriptions SET status = 'failed' WHERE attachment_id = ?`, attachment.id);

  const response = await h.inject(carol, {
    method: "POST",
    url: `/api/attachments/${attachment.id}/transcription/retry`,
  });
  assert.equal(response.statusCode, 404);
  assert.equal(
    h.db.get<{ status: string }>(
      `SELECT status FROM transcriptions WHERE attachment_id = ?`,
      attachment.id,
    )?.status,
    "failed",
    "the job is untouched",
  );
});
