/**
 * Search surface: both FTS indices, membership enforcement, soft-delete
 * exclusion and de-duplication by message (`FR-27`, `D-26`, `D-10`).
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  api,
  createGroup,
  makeHarness,
  seedUser,
  type ErrorShape,
  type Harness,
  type MessageShape,
} from "./helpers.js";

interface SearchHitShape {
  messageId: number;
  conversationId: number;
  authorId: number;
  source: "message" | "transcript";
  snippet: string;
  attachmentId: number | null;
}

/** A voice note already attached to a message, plus its STT output in FTS. */
function seedTranscript(harness: Harness, messageId: number, uploadedBy: number, text: string): number {
  const created = harness.db.run(
    `INSERT INTO attachments
       (message_id, uploaded_by, kind, storage_key, mime, bytes, duration_ms, created_at)
     VALUES (?, ?, 'voice', ?, 'audio/ogg', 128, 1200, ?)`,
    messageId,
    uploadedBy,
    `voice-${messageId}.ogg`,
    Date.now(),
  );
  const attachmentId = Number(created.lastInsertRowid);
  harness.db.run(
    `INSERT INTO transcriptions_fts (text, attachment_id) VALUES (?, ?)`,
    text,
    attachmentId,
  );
  return attachmentId;
}

test("search unions text and transcripts, dedupes by message and hides deleted rows", async (t) => {
  const h = await makeHarness();
  t.after(() => h.close());
  const owner = seedUser(h, { handle: "owner" });
  const member = seedUser(h, { handle: "member" });
  const outsider = seedUser(h, { handle: "outsider" });
  const conversationId = await createGroup(h, owner, "Search", [member.id]);

  const first = await api(h, owner, "POST", `/api/conversations/${conversationId}/messages`, {
    body: "the falcon lands at dawn",
  });
  const firstMessage = first.json<{ message: MessageShape }>().message;
  const firstAttachment = seedTranscript(h, firstMessage.id, owner.id, "falcon spoken aloud");

  const second = await api(h, member, "POST", `/api/conversations/${conversationId}/messages`, {
    body: "unrelated chatter",
  });
  const secondMessage = second.json<{ message: MessageShape }>().message;
  const secondAttachment = seedTranscript(h, secondMessage.id, member.id, "hidden falcon in the audio");

  const both = await api(h, member, "GET", "/api/search?q=falcon");
  assert.equal(both.statusCode, 200);
  const hits = both.json<{ results: SearchHitShape[] }>().results;
  assert.equal(hits.length, 2, "one hit per message, not per index row");
  const byMessage = new Map(hits.map((hit) => [hit.messageId, hit]));
  assert.equal(byMessage.get(firstMessage.id)?.source, "message", "text hit wins over transcript");
  assert.equal(byMessage.get(firstMessage.id)?.attachmentId, null);
  assert.equal(byMessage.get(secondMessage.id)?.source, "transcript");
  assert.equal(byMessage.get(secondMessage.id)?.attachmentId, secondAttachment);
  assert.match(byMessage.get(secondMessage.id)?.snippet ?? "", /<mark>falcon<\/mark>/);
  assert.equal(firstAttachment > 0, true);

  const transcriptOnly = await api(h, owner, "GET", "/api/search?q=audio");
  const transcriptHits = transcriptOnly.json<{ results: SearchHitShape[] }>().results;
  assert.deepEqual(
    transcriptHits.map((hit) => [hit.messageId, hit.source]),
    [[secondMessage.id, "transcript"]],
  );

  const isolated = await api(h, outsider, "GET", "/api/search?q=falcon");
  assert.deepEqual(isolated.json<{ results: SearchHitShape[] }>().results, []);

  const filteredOut = await api(
    h,
    outsider,
    "GET",
    `/api/search?q=falcon&conversationId=${conversationId}`,
  );
  assert.equal(filteredOut.statusCode, 404);
  assert.equal(filteredOut.json<ErrorShape>().error.code, "not_found");

  const authorFiltered = await api(
    h,
    owner,
    "GET",
    `/api/search?q=falcon&authorId=${member.id}`,
  );
  const authorHits = authorFiltered.json<{ results: SearchHitShape[] }>().results;
  assert.deepEqual(
    authorHits.map((hit) => hit.messageId),
    [secondMessage.id],
  );

  const quoted = await api(h, owner, "GET", `/api/search?q=${encodeURIComponent('"falcon')}`);
  assert.equal(quoted.statusCode, 200, "user quotes never break the FTS expression");

  await api(h, owner, "DELETE", `/api/messages/${firstMessage.id}`);
  await api(h, member, "DELETE", `/api/messages/${secondMessage.id}`);
  const gone = await api(h, owner, "GET", "/api/search?q=falcon");
  assert.deepEqual(gone.json<{ results: SearchHitShape[] }>().results, []);
});

test("channels are searchable by any registered user and filterable", async (t) => {
  const h = await makeHarness();
  t.after(() => h.close());
  const admin = seedUser(h, { handle: "admin", isAdmin: true });
  const member = seedUser(h, { handle: "member" });

  const created = await api(h, admin, "POST", "/api/conversations", {
    kind: "channel",
    name: "Dispatches",
  });
  const channel = created.json<{ conversation: { id: number } }>().conversation;
  await api(h, admin, "POST", `/api/conversations/${channel.id}/messages`, {
    body: "lighthouse keeper on duty",
  });

  const hits = await api(
    h,
    member,
    "GET",
    `/api/search?q=lighthouse&conversationId=${channel.id}`,
  );
  assert.equal(hits.statusCode, 200);
  const results = hits.json<{ results: SearchHitShape[] }>().results;
  assert.equal(results.length, 1);
  assert.equal(results[0]?.conversationId, channel.id);

  const empty = await api(h, member, "GET", "/api/search?q=%20%20%20");
  assert.equal(empty.statusCode, 400);
});
