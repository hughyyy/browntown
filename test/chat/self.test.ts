/**
 * Notes-to-self (`D-36`, `FR-44`): exactly one per user, pinned in the list,
 * normal messages inside, and no membership, ownership or leave semantics.
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  api,
  createGroup,
  makeHarness,
  seedUser,
  type ConversationShape,
  type ErrorShape,
  type MessageShape,
} from "./helpers.js";

test("concurrent notes-to-self calls yield exactly one conversation", async (t) => {
  const h = await makeHarness();
  t.after(() => h.close());
  const owner = seedUser(h, { handle: "owner" });

  const [first, second] = await Promise.all([
    api(h, owner, "GET", "/api/conversations/self"),
    api(h, owner, "GET", "/api/conversations/self"),
  ]);
  assert.equal(first.statusCode, 200);
  assert.equal(second.statusCode, 200);
  const firstId = first.json<{ conversation: ConversationShape }>().conversation.id;
  const secondId = second.json<{ conversation: ConversationShape }>().conversation.id;
  assert.equal(firstId, secondId);

  const rows = h.db.get<{ count: number }>(
    `SELECT COUNT(*) AS count FROM conversations WHERE kind = 'self'`,
  );
  assert.equal(rows?.count, 1);
  const members = h.db.all<{ user_id: number; role: string }>(
    `SELECT user_id, role FROM conversation_members WHERE conversation_id = ?`,
    firstId,
  );
  assert.deepEqual(members, [{ user_id: owner.id, role: "owner" }]);

  const again = await api(h, owner, "GET", "/api/conversations/self");
  assert.equal(again.json<{ conversation: ConversationShape }>().conversation.id, firstId);
});

test("the summary is marked self, has no name, and peers with the owner", async (t) => {
  const h = await makeHarness();
  t.after(() => h.close());
  const owner = seedUser(h, { handle: "owner" });

  const created = await api(h, owner, "GET", "/api/conversations/self");
  const conversation = created.json<{ conversation: ConversationShape }>().conversation;
  assert.equal(conversation.kind, "self");
  assert.equal(conversation.name, null);
  assert.equal(conversation.isSelf, true);
  assert.equal(conversation.role, "owner");
  assert.equal(conversation.members.length, 1);
  assert.deepEqual(
    conversation.members.map((row) => [row.id, row.role]),
    [[owner.id, "owner"]],
  );
  assert.equal(conversation.peer?.id, owner.id);
  assert.equal(conversation.peer?.handle, "owner");
  assert.equal(conversation.peer?.presence, "offline");
});

test("the list pins notes-to-self first, above newer activity", async (t) => {
  const h = await makeHarness();
  t.after(() => h.close());
  const owner = seedUser(h, { handle: "owner" });

  const created = await api(h, owner, "GET", "/api/conversations/self");
  const selfId = created.json<{ conversation: ConversationShape }>().conversation.id;
  const groupId = await createGroup(h, owner, "Busy", []);
  const sent = await api(h, owner, "POST", `/api/conversations/${groupId}/messages`, {
    body: "newer activity",
  });
  assert.equal(sent.statusCode, 201);

  const list = await api(h, owner, "GET", "/api/conversations");
  const conversations = list.json<{ conversations: ConversationShape[] }>().conversations;
  assert.equal(conversations[0]?.id, selfId, "self is pinned first");
  assert.equal(conversations[0]?.isSelf, true);
  assert.equal(conversations[1]?.id, groupId);
});

test("sending and paging work inside notes-to-self", async (t) => {
  const h = await makeHarness();
  t.after(() => h.close());
  const owner = seedUser(h, { handle: "owner" });
  const created = await api(h, owner, "GET", "/api/conversations/self");
  const selfId = created.json<{ conversation: ConversationShape }>().conversation.id;

  const sent = await api(h, owner, "POST", `/api/conversations/${selfId}/messages`, {
    body: "buy milk",
  });
  assert.equal(sent.statusCode, 201);
  const page = await api(h, owner, "GET", `/api/conversations/${selfId}/messages`);
  assert.equal(page.statusCode, 200);
  const messages = page.json<{ messages: MessageShape[] }>().messages;
  assert.deepEqual(
    messages.map((message) => [message.body, message.authorId]),
    [["buy milk", owner.id]],
  );

  const search = await api(h, owner, "GET", "/api/search?q=milk");
  assert.equal(
    search
      .json<{ results: { conversationId: number }[] }>()
      .results.some((hit) => hit.conversationId === selfId),
    true,
  );
});

test("leave, membership and ownership transfer refuse notes-to-self", async (t) => {
  const h = await makeHarness();
  t.after(() => h.close());
  const owner = seedUser(h, { handle: "owner" });
  const other = seedUser(h, { handle: "other" });
  const admin = seedUser(h, { handle: "admin", isAdmin: true });
  const created = await api(h, owner, "GET", "/api/conversations/self");
  const selfId = created.json<{ conversation: ConversationShape }>().conversation.id;

  const left = await api(h, owner, "POST", `/api/conversations/${selfId}/leave`);
  assert.equal(left.statusCode, 400);
  assert.equal(left.json<ErrorShape>().error.code, "not_supported");

  const members = await api(h, owner, "PATCH", `/api/conversations/${selfId}`, {
    add: [other.id],
  });
  assert.equal(members.statusCode, 400);
  assert.equal(members.json<ErrorShape>().error.code, "not_supported");

  const renamed = await api(h, owner, "PATCH", `/api/conversations/${selfId}`, {
    name: "Mine",
  });
  assert.equal(renamed.statusCode, 400);
  assert.equal(renamed.json<ErrorShape>().error.code, "not_supported");

  const transferred = await api(
    h,
    admin,
    "PATCH",
    `/api/admin/conversations/${selfId}/owner`,
    { userId: owner.id },
  );
  assert.equal(transferred.statusCode, 400);
  assert.equal(transferred.json<ErrorShape>().error.code, "not_supported");
});
