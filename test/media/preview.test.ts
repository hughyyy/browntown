import assert from "node:assert/strict";
import test from "node:test";
import { createHarness, png, TINY_GIF, type Harness, type TestUser } from "./helpers.js";

async function uploadPhoto(h: Harness, user: TestUser) {
  const response = await h.upload(user, {
    kind: "photo",
    data: await png(120, 80),
    filename: "draft.png",
    contentType: "image/png",
  });
  assert.equal(response.statusCode, 201, response.body);
  return response.json() as { id: number; bytes: number };
}

test("preview serves the uploader's own unclaimed draft with no-store headers", async (t) => {
  const h = await createHarness();
  t.after(() => h.close());
  const alice = h.user("alice");
  const bob = h.user("bob");
  const carol = h.user("carol");
  const draft = await uploadPhoto(h, alice);

  const own = await h.inject(alice, {
    method: "GET",
    url: `/api/uploads/${draft.id}/preview`,
  });
  assert.equal(own.statusCode, 200, own.body);
  assert.equal(own.headers["content-type"], "image/webp");
  assert.equal(own.headers["cache-control"], "private, no-store");
  assert.equal(own.headers["x-content-type-options"], "nosniff");
  assert.equal(own.headers["content-length"], String(own.rawPayload.byteLength));
  assert.equal(own.rawPayload.byteLength, draft.bytes);
  assert.equal(own.rawPayload.subarray(0, 4).toString("ascii"), "RIFF");

  // Another user's draft is a 404 and the bytes never leave the server.
  for (const viewer of [bob, carol]) {
    const other = await h.inject(viewer, {
      method: "GET",
      url: `/api/uploads/${draft.id}/preview`,
    });
    assert.equal(other.statusCode, 404, other.body);
    assert.equal(other.json<{ error: { code: string } }>().error.code, "not_found");
    assert.equal(other.rawPayload.toString("latin1").includes("RIFF"), false);
  }

  // Session required.
  const anonymous = await h.inject(null, {
    method: "GET",
    url: `/api/uploads/${draft.id}/preview`,
  });
  assert.equal(anonymous.statusCode, 401);

  // Once a message claims it, the draft preview stops answering.
  const conversationId = h.conversation("group", [alice.id, bob.id], "Drafts");
  const messageId = h.message(conversationId, alice.id, "sent");
  h.claim(draft.id, messageId);
  const claimed = await h.inject(alice, {
    method: "GET",
    url: `/api/uploads/${draft.id}/preview`,
  });
  assert.equal(claimed.statusCode, 404, claimed.body);

  const malformed = await h.inject(alice, {
    method: "GET",
    url: "/api/uploads/not-a-number/preview",
  });
  assert.equal(malformed.statusCode, 404);
  const missing = await h.inject(alice, {
    method: "GET",
    url: "/api/uploads/999999/preview",
  });
  assert.equal(missing.statusCode, 404);
});

test("preview serves a GIF draft but refuses a non-image draft", async (t) => {
  const h = await createHarness();
  t.after(() => h.close());
  const alice = h.user("alice");

  const gifUpload = await h.upload(alice, {
    kind: "gif",
    data: TINY_GIF,
    filename: "wave.gif",
    contentType: "image/gif",
  });
  assert.equal(gifUpload.statusCode, 201, gifUpload.body);
  const gif = gifUpload.json() as { id: number };
  const gifPreview = await h.inject(alice, {
    method: "GET",
    url: `/api/uploads/${gif.id}/preview`,
  });
  assert.equal(gifPreview.statusCode, 200, gifPreview.body);
  assert.equal(gifPreview.headers["content-type"], "image/webp");

  const voiceId = Number(
    h.db.run(
      `INSERT INTO attachments
         (message_id, uploaded_by, kind, storage_key, mime, bytes, duration_ms, created_at)
       VALUES (NULL, ?, 'voice', '202612/voice.ogg', 'audio/ogg', 4, 1000, ?)`,
      alice.id,
      Date.now(),
    ).lastInsertRowid,
  );
  const voicePreview = await h.inject(alice, {
    method: "GET",
    url: `/api/uploads/${voiceId}/preview`,
  });
  assert.equal(voicePreview.statusCode, 404, voicePreview.body);
});
