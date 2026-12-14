/**
 * Message surface: sending, attachment claims, pagination, edit, soft delete,
 * reactions and the `message.*` frames.
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  api,
  connect,
  createGroup,
  makeHarness,
  seedUser,
  type ErrorShape,
  type Harness,
  type MessageShape,
} from "./helpers.js";

function seedAttachment(harness: Harness, uploadedBy: number, kind = "image"): number {
  const created = harness.db.run(
    `INSERT INTO attachments
       (message_id, uploaded_by, kind, storage_key, mime, bytes, width, height, created_at)
     VALUES (NULL, ?, ?, ?, ?, 1, NULL, NULL, ?)`,
    uploadedBy,
    kind,
    `${kind}-${uploadedBy}-${Date.now()}.webp`,
    kind === "voice" ? "audio/ogg" : "image/webp",
    Date.now(),
  );
  return Number(created.lastInsertRowid);
}

test("pagination is stable with duplicate timestamps", async (t) => {
  const h = await makeHarness();
  t.after(() => h.close());
  const owner = seedUser(h, { handle: "owner" });
  const member = seedUser(h, { handle: "member" });
  const conversationId = await createGroup(h, owner, "Pages", [member.id]);

  for (let index = 1; index <= 5; index += 1) {
    h.db.run(
      `INSERT INTO messages (conversation_id, author_id, body, created_at)
       VALUES (?, ?, ?, ?)`,
      conversationId,
      owner.id,
      `m${index}`,
      1000,
    );
  }

  const page = async (query: string) => {
    const response = await api(
      h,
      member,
      "GET",
      `/api/conversations/${conversationId}/messages${query}`,
    );
    assert.equal(response.statusCode, 200);
    return response.json<{ messages: MessageShape[]; hasMore: boolean }>();
  };

  const newest = await page("?limit=2");
  assert.deepEqual(
    newest.messages.map((message) => message.body),
    ["m5", "m4"],
  );
  assert.equal(newest.hasMore, true);

  const older = await page("?limit=2&before=4");
  assert.deepEqual(
    older.messages.map((message) => message.body),
    ["m3", "m2"],
  );

  const oldest = await page("?limit=2&before=2");
  assert.deepEqual(
    oldest.messages.map((message) => message.body),
    ["m1"],
  );
  assert.equal(oldest.hasMore, false);

  const gap = await page("?limit=2&after=3");
  assert.deepEqual(
    gap.messages.map((message) => message.body),
    ["m4", "m5"],
  );
  assert.equal(gap.hasMore, false);

  const both = await api(
    h,
    member,
    "GET",
    `/api/conversations/${conversationId}/messages?before=5&after=1`,
  );
  assert.equal(both.statusCode, 400);
  assert.equal(both.json<ErrorShape>().error.code, "validation");
});

test("attachments are claimed from the author's own unclaimed drafts, at most four", async (t) => {
  const h = await makeHarness();
  t.after(() => h.close());
  const owner = seedUser(h, { handle: "owner" });
  const member = seedUser(h, { handle: "member" });
  const conversationId = await createGroup(h, owner, "Media", [member.id]);

  const ownDraft = seedAttachment(h, owner.id);
  const secondDraft = seedAttachment(h, owner.id, "voice");
  const foreignDraft = seedAttachment(h, member.id);

  const sent = await api(h, owner, "POST", `/api/conversations/${conversationId}/messages`, {
    body: "",
    attachmentIds: [ownDraft],
  });
  assert.equal(sent.statusCode, 201);
  const message = sent.json<{ message: MessageShape }>().message;
  assert.equal(message.attachments.length, 1);
  assert.equal(message.attachments[0]?.id, ownDraft);
  assert.equal(message.attachments[0]?.url, `/media/${ownDraft}`);

  const repeated = await api(h, owner, "POST", `/api/conversations/${conversationId}/messages`, {
    attachmentIds: [ownDraft],
  });
  assert.equal(repeated.statusCode, 400);
  assert.equal(repeated.json<ErrorShape>().error.code, "invalid_attachment");

  const foreign = await api(h, owner, "POST", `/api/conversations/${conversationId}/messages`, {
    attachmentIds: [foreignDraft],
  });
  assert.equal(foreign.statusCode, 400);
  assert.equal(foreign.json<ErrorShape>().error.code, "invalid_attachment");

  const deduped = await api(h, owner, "POST", `/api/conversations/${conversationId}/messages`, {
    attachmentIds: [secondDraft, secondDraft],
  });
  assert.equal(deduped.statusCode, 201);
  assert.equal(
    deduped.json<{ message: MessageShape }>().message.attachments.length,
    1,
    "the same draft listed twice is claimed once",
  );

  const tooMany = await api(h, owner, "POST", `/api/conversations/${conversationId}/messages`, {
    attachmentIds: [1, 2, 3, 4, 5],
  });
  assert.equal(tooMany.statusCode, 400);

  const empty = await api(h, owner, "POST", `/api/conversations/${conversationId}/messages`, {
    body: "   ",
  });
  assert.equal(empty.statusCode, 400);
  assert.equal(empty.json<ErrorShape>().error.code, "empty_message");
});

test("editing is author-only and moves the search row", async (t) => {
  const h = await makeHarness();
  t.after(() => h.close());
  const owner = seedUser(h, { handle: "owner" });
  const member = seedUser(h, { handle: "member" });
  const admin = seedUser(h, { handle: "admin", isAdmin: true });
  const conversationId = await createGroup(h, owner, "Edits", [member.id, admin.id]);

  const sent = await api(h, owner, "POST", `/api/conversations/${conversationId}/messages`, {
    body: "original phrase",
  });
  const messageId = sent.json<{ message: MessageShape }>().message.id;

  const otherMember = await api(h, member, "PATCH", `/api/messages/${messageId}`, {
    body: "not mine",
  });
  assert.equal(otherMember.statusCode, 403);
  const adminEdit = await api(h, admin, "PATCH", `/api/messages/${messageId}`, {
    body: "admin edit",
  });
  assert.equal(adminEdit.statusCode, 403, "an admin cannot edit someone else's message");

  const edited = await api(h, owner, "PATCH", `/api/messages/${messageId}`, {
    body: "replacement phrase",
  });
  assert.equal(edited.statusCode, 200);
  const message = edited.json<{ message: MessageShape }>().message;
  assert.equal(message.body, "replacement phrase");
  assert.equal(typeof message.editedAt, "number");

  const stale = await api(h, owner, "GET", "/api/search?q=original");
  assert.deepEqual(stale.json<{ results: unknown[] }>().results, []);
  const fresh = await api(h, owner, "GET", "/api/search?q=replacement");
  const hits = fresh.json<{ results: { messageId: number; snippet: string }[] }>().results;
  assert.equal(hits.length, 1);
  assert.equal(hits[0]?.messageId, messageId);
  assert.match(hits[0]?.snippet ?? "", /<mark>replacement<\/mark>/);

  const blank = await api(h, owner, "PATCH", `/api/messages/${messageId}`, { body: "   " });
  assert.equal(blank.statusCode, 400);
});

test("soft delete hides the message from pages, search and reactions; admins may delete", async (t) => {
  const h = await makeHarness();
  t.after(() => h.close());
  const owner = seedUser(h, { handle: "owner" });
  const member = seedUser(h, { handle: "member" });
  const admin = seedUser(h, { handle: "admin", isAdmin: true });
  const conversationId = await createGroup(h, owner, "Deletes", [member.id, admin.id]);
  const attachmentId = seedAttachment(h, owner.id);

  const sent = await api(h, owner, "POST", `/api/conversations/${conversationId}/messages`, {
    body: "ephemeral secret",
    attachmentIds: [attachmentId],
  });
  const messageId = sent.json<{ message: MessageShape }>().message.id;

  const reacted = await api(h, member, "POST", `/api/messages/${messageId}/reactions`, {
    emoji: "👍",
  });
  assert.equal(reacted.statusCode, 200);

  const refused = await api(h, member, "DELETE", `/api/messages/${messageId}`);
  assert.equal(refused.statusCode, 403, "a plain member cannot delete someone else's message");

  const deleted = await api(h, admin, "DELETE", `/api/messages/${messageId}`);
  assert.equal(deleted.statusCode, 200);

  const page = await api(h, owner, "GET", `/api/conversations/${conversationId}/messages`);
  assert.equal(
    page
      .json<{ messages: MessageShape[] }>()
      .messages.some((message) => message.id === messageId),
    false,
  );

  const search = await api(h, owner, "GET", "/api/search?q=ephemeral");
  assert.deepEqual(search.json<{ results: unknown[] }>().results, []);

  const reaction = await api(h, owner, "POST", `/api/messages/${messageId}/reactions`, {
    emoji: "👍",
  });
  assert.equal(reaction.statusCode, 404);
  const edit = await api(h, owner, "PATCH", `/api/messages/${messageId}`, { body: "nope" });
  assert.equal(edit.statusCode, 404);
  const again = await api(h, admin, "DELETE", `/api/messages/${messageId}`);
  assert.equal(again.statusCode, 404);

  // `D-10`: the row, body and attachment row are retained; no product surface serves them.
  const row = h.db.get<{ body: string; deleted_at: number | null }>(
    `SELECT body, deleted_at FROM messages WHERE id = ?`,
    messageId,
  );
  assert.equal(row?.body, "ephemeral secret");
  assert.equal(typeof row?.deleted_at, "number");
  const attachment = h.db.get<{ message_id: number | null }>(
    `SELECT message_id FROM attachments WHERE id = ?`,
    attachmentId,
  );
  assert.equal(attachment?.message_id, messageId);
});

test("reactions toggle and reject anything that is not a single emoji", async (t) => {
  const h = await makeHarness();
  t.after(() => h.close());
  const owner = seedUser(h, { handle: "owner" });
  const member = seedUser(h, { handle: "member" });
  const conversationId = await createGroup(h, owner, "Reactions", [member.id]);
  const sent = await api(h, owner, "POST", `/api/conversations/${conversationId}/messages`, {
    body: "react to me",
  });
  const messageId = sent.json<{ message: MessageShape }>().message.id;

  const added = await api(h, owner, "POST", `/api/messages/${messageId}/reactions`, {
    emoji: "👍",
  });
  assert.deepEqual(added.json<{ message: MessageShape }>().message.reactions, [
    { emoji: "👍", userIds: [owner.id] },
  ]);

  const removed = await api(h, owner, "POST", `/api/messages/${messageId}/reactions`, {
    emoji: "👍",
  });
  assert.deepEqual(removed.json<{ message: MessageShape }>().message.reactions, []);

  const second = await api(h, member, "POST", `/api/messages/${messageId}/reactions`, {
    emoji: "❤️",
  });
  assert.equal(second.statusCode, 200);

  const invalid = await api(h, owner, "POST", `/api/messages/${messageId}/reactions`, {
    emoji: "ab",
  });
  assert.equal(invalid.statusCode, 400);
  assert.equal(invalid.json<ErrorShape>().error.code, "invalid_emoji");

  const missing = await api(h, owner, "POST", "/api/messages/999999/reactions", {
    emoji: "👍",
  });
  assert.equal(missing.statusCode, 404);
});

test("mentions write rows and flag the conversation unread for the mentioned user", async (t) => {
  const h = await makeHarness();
  t.after(() => h.close());
  const owner = seedUser(h, { handle: "owner" });
  const bob = seedUser(h, { handle: "bob" });
  const outsider = seedUser(h, { handle: "outsider" });
  const conversationId = await createGroup(h, owner, "Mentions", [bob.id]);

  const sent = await api(h, owner, "POST", `/api/conversations/${conversationId}/messages`, {
    body: "hi @bob, come look",
  });
  const message = sent.json<{ message: MessageShape }>().message;
  assert.deepEqual(message.mentions, [bob.id]);

  const rows = h.db.all<{ user_id: number }>(
    `SELECT user_id FROM message_mentions WHERE message_id = ?`,
    message.id,
  );
  assert.deepEqual(
    rows.map((row) => row.user_id),
    [bob.id],
  );

  const list = await api(h, bob, "GET", "/api/conversations");
  const summary = list
    .json<{ conversations: { id: number; unreadCount: number; unreadMentions: number }[] }>()
    .conversations.find((conversation) => conversation.id === conversationId);
  assert.equal(summary?.unreadCount, 1);
  assert.equal(summary?.unreadMentions, 1);

  // REALTIME owns the read cursor; advancing it clears both counters.
  h.db.run(
    `UPDATE conversation_members SET last_read_message_id = ?
      WHERE conversation_id = ? AND user_id = ?`,
    message.id,
    conversationId,
    bob.id,
  );
  const read = await api(h, bob, "GET", "/api/conversations");
  const afterRead = read
    .json<{ conversations: { id: number; unreadCount: number; unreadMentions: number }[] }>()
    .conversations.find((conversation) => conversation.id === conversationId);
  assert.equal(afterRead?.unreadCount, 0);
  assert.equal(afterRead?.unreadMentions, 0);

  // A handle outside the conversation is not a mention there.
  const ignored = await api(h, owner, "POST", `/api/conversations/${conversationId}/messages`, {
    body: "@outsider this is not for you",
  });
  assert.deepEqual(ignored.json<{ message: MessageShape }>().message.mentions, []);
  const outsiderRead = await api(h, outsider, "GET", `/api/conversations/${conversationId}/messages`);
  assert.equal(outsiderRead.statusCode, 404);
});

test("message frames reach members only", async (t) => {
  const h = await makeHarness();
  t.after(() => h.close());
  const owner = seedUser(h, { handle: "owner" });
  const member = seedUser(h, { handle: "member" });
  const outsider = seedUser(h, { handle: "outsider" });
  const conversationId = await createGroup(h, owner, "Live", [member.id]);
  const ownerSocket = connect(h, owner);
  const memberSocket = connect(h, member);
  const outsiderSocket = connect(h, outsider);

  const sent = await api(h, owner, "POST", `/api/conversations/${conversationId}/messages`, {
    body: "live",
  });
  const messageId = sent.json<{ message: MessageShape }>().message.id;
  assert.equal(ownerSocket.frames.at(-1)?.t, "message.new");
  assert.equal(memberSocket.frames.at(-1)?.t, "message.new");
  assert.equal(outsiderSocket.frames.length, 0);

  await api(h, owner, "PATCH", `/api/messages/${messageId}`, { body: "live, edited" });
  assert.equal(memberSocket.frames.at(-1)?.t, "message.updated");

  await api(h, member, "POST", `/api/messages/${messageId}/reactions`, { emoji: "🎉" });
  assert.equal(ownerSocket.frames.at(-1)?.t, "message.updated");

  await api(h, owner, "DELETE", `/api/messages/${messageId}`);
  assert.equal(memberSocket.frames.at(-1)?.t, "message.deleted");
  assert.equal(outsiderSocket.frames.length, 0);
});

test("message sends are rate limited per user", async (t) => {
  const h = await makeHarness();
  t.after(() => h.close());
  const owner = seedUser(h, { handle: "owner" });
  const member = seedUser(h, { handle: "member" });
  const conversationId = await createGroup(h, owner, "Limits", [member.id]);

  for (let index = 0; index < 30; index += 1) {
    const response = await api(h, owner, "POST", `/api/conversations/${conversationId}/messages`, {
      body: `burst ${index}`,
    });
    assert.equal(response.statusCode, 201);
  }
  const limited = await api(h, owner, "POST", `/api/conversations/${conversationId}/messages`, {
    body: "one too many",
  });
  assert.equal(limited.statusCode, 429);
  assert.equal(limited.json<ErrorShape>().error.code, "rate_limited");

  const unaffected = await api(h, member, "POST", `/api/conversations/${conversationId}/messages`, {
    body: "still allowed",
  });
  assert.equal(unaffected.statusCode, 201, "the limit is keyed by user, not by address");
});

test("message pages carry each attachment's transcription state", async (t) => {
  const h = await makeHarness();
  t.after(() => h.close());
  const owner = seedUser(h, { handle: "owner" });
  const conversationId = await createGroup(h, owner, "Voices", []);

  const pending = seedAttachment(h, owner.id, "voice");
  const done = seedAttachment(h, owner.id, "voice");
  const failed = seedAttachment(h, owner.id, "voice");
  const image = seedAttachment(h, owner.id, "image");
  h.db.run(
    `INSERT INTO transcriptions (attachment_id, status, attempts)
     VALUES (?, 'pending', 0)`,
    pending,
  );
  h.db.run(
    `INSERT INTO transcriptions (attachment_id, status, text, language, confidence, attempts)
     VALUES (?, 'done', 'hello from the audio', 'en', 0.91, 1)`,
    done,
  );
  h.db.run(
    `INSERT INTO transcriptions (attachment_id, status, error, attempts)
     VALUES (?, 'failed', 'model crashed', 3)`,
    failed,
  );

  const sent = await api(h, owner, "POST", `/api/conversations/${conversationId}/messages`, {
    body: "listen",
    attachmentIds: [pending, done, failed, image],
  });
  assert.equal(sent.statusCode, 201);
  const messageId = sent.json<{ message: MessageShape }>().message.id;

  const page = await api(h, owner, "GET", `/api/conversations/${conversationId}/messages`);
  assert.equal(page.statusCode, 200);
  const [message] = page.json<{ messages: MessageShape[] }>().messages;
  const byId = new Map((message?.attachments ?? []).map((row) => [row.id, row]));
  assert.deepEqual(byId.get(pending)?.transcription, {
    status: "pending",
    text: null,
    language: null,
    confidence: null,
  });
  assert.deepEqual(byId.get(done)?.transcription, {
    status: "done",
    text: "hello from the audio",
    language: "en",
    confidence: 0.91,
  });
  assert.equal(byId.get(failed)?.transcription?.status, "failed");
  assert.equal(byId.get(image)?.transcription, null);

  // A deleted message leaves the page, so its attachments (and transcripts)
  // have no DTO to carry; the rows stay for `D-10`.
  const deleted = await api(h, owner, "DELETE", `/api/messages/${messageId}`);
  assert.equal(deleted.statusCode, 200);
  const after = await api(h, owner, "GET", `/api/conversations/${conversationId}/messages`);
  assert.deepEqual(after.json<{ messages: MessageShape[] }>().messages, []);
  const kept = h.db.get<{ count: number }>(
    `SELECT COUNT(*) AS count FROM transcriptions WHERE attachment_id IN (?, ?, ?)`,
    pending,
    done,
    failed,
  );
  assert.equal(kept?.count, 3);
});
