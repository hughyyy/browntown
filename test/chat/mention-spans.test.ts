/**
 * Mention spans (`D-52`, `FR-43`): where each resolved `@handle` sits in the
 * body, kept in step with edits and removed with the message.
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  api,
  createGroup,
  makeHarness,
  seedUser,
  type ConversationShape,
  type MessageShape,
} from "./helpers.js";

interface SpanRow {
  user_id: number;
  start: number;
  length: number;
}

test("two mentions record spans at their exact offsets", async (t) => {
  const h = await makeHarness();
  t.after(() => h.close());
  const author = seedUser(h, { handle: "author" });
  const alice = seedUser(h, { handle: "alice" });
  const bob = seedUser(h, { handle: "bob" });
  const conversationId = await createGroup(h, author, "Spans", [alice.id, bob.id]);

  const sent = await api(h, author, "POST", `/api/conversations/${conversationId}/messages`, {
    body: "ping @alice and @bob",
  });
  assert.equal(sent.statusCode, 201);
  const message = sent.json<{ message: MessageShape }>().message;
  assert.deepEqual(message.mentionSpans, [
    { userId: alice.id, start: 5, length: 6 },
    { userId: bob.id, start: 16, length: 4 },
  ]);
  // The unread signal still comes from `message_mentions`.
  assert.deepEqual([...message.mentions].sort(), [alice.id, bob.id].sort());

  const page = await api(h, author, "GET", `/api/conversations/${conversationId}/messages`);
  assert.deepEqual(
    page.json<{ messages: MessageShape[] }>().messages[0]?.mentionSpans,
    message.mentionSpans,
  );
  const rows = h.db.all<SpanRow>(
    `SELECT user_id, start, length FROM message_mention_spans
      WHERE message_id = ? ORDER BY start`,
    message.id,
  );
  assert.deepEqual(rows, [
    { user_id: alice.id, start: 5, length: 6 },
    { user_id: bob.id, start: 16, length: 4 },
  ]);

  const list = await api(h, bob, "GET", "/api/conversations");
  const summary = list
    .json<{ conversations: ConversationShape[] }>()
    .conversations.find((conversation) => conversation.id === conversationId);
  assert.equal(summary?.unreadMentions, 1);
});

test("editing recomputes spans and drops the stale ones", async (t) => {
  const h = await makeHarness();
  t.after(() => h.close());
  const author = seedUser(h, { handle: "author" });
  const alice = seedUser(h, { handle: "alice" });
  const bob = seedUser(h, { handle: "bob" });
  const conversationId = await createGroup(h, author, "Edits", [alice.id, bob.id]);

  const sent = await api(h, author, "POST", `/api/conversations/${conversationId}/messages`, {
    body: "hi @alice",
  });
  const messageId = sent.json<{ message: MessageShape }>().message.id;
  assert.deepEqual(sent.json<{ message: MessageShape }>().message.mentionSpans, [
    { userId: alice.id, start: 3, length: 6 },
  ]);

  const edited = await api(h, author, "PATCH", `/api/messages/${messageId}`, {
    body: "now @bob",
  });
  assert.equal(edited.statusCode, 200);
  assert.deepEqual(edited.json<{ message: MessageShape }>().message.mentionSpans, [
    { userId: bob.id, start: 4, length: 4 },
  ]);
  const rows = h.db.all<SpanRow>(
    `SELECT user_id, start, length FROM message_mention_spans WHERE message_id = ?`,
    messageId,
  );
  assert.deepEqual(rows, [{ user_id: bob.id, start: 4, length: 4 }]);
  const mentionRows = h.db.all<{ user_id: number }>(
    `SELECT user_id FROM message_mentions WHERE message_id = ?`,
    messageId,
  );
  assert.deepEqual(mentionRows, [{ user_id: bob.id }]);
});

test("unknown, inactive and non-boundary handles are ignored", async (t) => {
  const h = await makeHarness();
  t.after(() => h.close());
  const author = seedUser(h, { handle: "author" });
  const alice = seedUser(h, { handle: "alice" });
  const bob = seedUser(h, { handle: "bob" });
  const outsider = seedUser(h, { handle: "outsider" });
  const conversationId = await createGroup(h, author, "Ignore", [alice.id, bob.id]);

  const plain = await api(h, author, "POST", `/api/conversations/${conversationId}/messages`, {
    body: "no mentions here",
  });
  assert.deepEqual(plain.json<{ message: MessageShape }>().message.mentionSpans, []);

  const unknown = await api(h, author, "POST", `/api/conversations/${conversationId}/messages`, {
    body: "@ghost are you there",
  });
  assert.deepEqual(unknown.json<{ message: MessageShape }>().message.mentionSpans, []);
  const ghostRows = h.db.get<{ count: number }>(
    `SELECT COUNT(*) AS count FROM message_mention_spans WHERE message_id = ?`,
    unknown.json<{ message: MessageShape }>().message.id,
  );
  assert.equal(ghostRows?.count, 0);

  // A handle glued to a preceding word character is not a token.
  const glued = await api(h, author, "POST", `/api/conversations/${conversationId}/messages`, {
    body: "mail@alice is an address",
  });
  assert.deepEqual(glued.json<{ message: MessageShape }>().message.mentionSpans, []);

  // A known active handle is a renderable span even outside the conversation;
  // only members get the unread row.
  const outside = await api(h, author, "POST", `/api/conversations/${conversationId}/messages`, {
    body: "hi @outsider",
  });
  const outsideMessage = outside.json<{ message: MessageShape }>().message;
  assert.deepEqual(outsideMessage.mentionSpans, [
    { userId: outsider.id, start: 3, length: 9 },
  ]);
  assert.equal(
    h.db.get<{ count: number }>(
      `SELECT COUNT(*) AS count FROM message_mentions WHERE message_id = ?`,
      outsideMessage.id,
    )?.count,
    0,
  );

  // A known but deactivated account resolves to nothing.
  h.db.run(`UPDATE users SET is_active = 0 WHERE id = ?`, outsider.id);
  const inactive = await api(h, author, "POST", `/api/conversations/${conversationId}/messages`, {
    body: "@outsider ping",
  });
  assert.deepEqual(inactive.json<{ message: MessageShape }>().message.mentionSpans, []);
});

test("deleting a message cascades its spans", async (t) => {
  const h = await makeHarness();
  t.after(() => h.close());
  const author = seedUser(h, { handle: "author" });
  const alice = seedUser(h, { handle: "alice" });
  const conversationId = await createGroup(h, author, "Cascade", [alice.id]);
  const sent = await api(h, author, "POST", `/api/conversations/${conversationId}/messages`, {
    body: "@alice one last time",
  });
  const messageId = sent.json<{ message: MessageShape }>().message.id;
  assert.equal(
    h.db.get<{ count: number }>(
      `SELECT COUNT(*) AS count FROM message_mention_spans WHERE message_id = ?`,
      messageId,
    )?.count,
    1,
  );

  const deleted = await api(h, author, "DELETE", `/api/messages/${messageId}`);
  assert.equal(deleted.statusCode, 200);
  assert.equal(
    h.db.get<{ count: number }>(
      `SELECT COUNT(*) AS count FROM message_mention_spans WHERE message_id = ?`,
      messageId,
    )?.count,
    0,
  );
  assert.equal(
    h.db.get<{ count: number }>(
      `SELECT COUNT(*) AS count FROM message_mentions WHERE message_id = ?`,
      messageId,
    )?.count,
    1,
    "mention rows are retained like the body; unread queries filter deleted messages",
  );

  // A hard delete — the last member leaving — cascades through the FK too.
  const solo = seedUser(h, { handle: "solo" });
  const soloConversation = await createGroup(h, solo, "Solo", []);
  const soloSent = await api(h, solo, "POST", `/api/conversations/${soloConversation}/messages`, {
    body: "@alice gone with the group",
  });
  const soloMessageId = soloSent.json<{ message: MessageShape }>().message.id;
  assert.equal(
    h.db.get<{ count: number }>(
      `SELECT COUNT(*) AS count FROM message_mention_spans WHERE message_id = ?`,
      soloMessageId,
    )?.count,
    1,
  );
  const left = await api(h, solo, "POST", `/api/conversations/${soloConversation}/leave`);
  assert.deepEqual(left.json(), { kind: "group", deleted: true });
  assert.equal(
    h.db.get<{ count: number }>(
      `SELECT COUNT(*) AS count FROM message_mention_spans WHERE message_id = ?`,
      soloMessageId,
    )?.count,
    0,
  );
});
