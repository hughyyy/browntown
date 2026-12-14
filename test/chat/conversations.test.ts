/**
 * Conversation surface: the membership boundary, the DM pair key, group
 * ownership rules and the channel rules from `D-03`/`D-29`/`D-30`/`D-34`.
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  api,
  connect,
  createGroup,
  makeHarness,
  seedUser,
  type ConversationShape,
  type ErrorShape,
  type MessageShape,
} from "./helpers.js";

test("a member reads; a non-member gets 404; removal takes effect immediately", async (t) => {
  const h = await makeHarness();
  t.after(() => h.close());
  const owner = seedUser(h, { handle: "owner" });
  const member = seedUser(h, { handle: "member" });
  const outsider = seedUser(h, { handle: "outsider" });
  const conversationId = await createGroup(h, owner, "Crew", [member.id]);

  const memberSocket = connect(h, member);
  const outsiderSocket = connect(h, outsider);

  const read = await api(h, member, "GET", `/api/conversations/${conversationId}/messages`);
  assert.equal(read.statusCode, 200);
  assert.deepEqual(read.json<{ messages: MessageShape[] }>().messages, []);

  const denied = await api(h, outsider, "GET", `/api/conversations/${conversationId}/messages`);
  assert.equal(denied.statusCode, 404);
  assert.equal(denied.json<ErrorShape>().error.code, "not_found");

  const sent = await api(h, owner, "POST", `/api/conversations/${conversationId}/messages`, {
    body: "first",
  });
  assert.equal(sent.statusCode, 201);
  assert.equal(memberSocket.frames.at(-1)?.t, "message.new");
  assert.equal(outsiderSocket.frames.length, 0, "a non-member socket receives nothing");

  const removed = await api(h, owner, "PATCH", `/api/conversations/${conversationId}`, {
    remove: [member.id],
  });
  assert.equal(removed.statusCode, 200);
  // `D-34`: the removed member's sockets are closed in the same call.
  assert.equal(memberSocket.closed?.code, 4001);

  const afterRemoval = await api(h, member, "GET", `/api/conversations/${conversationId}/messages`);
  assert.equal(afterRemoval.statusCode, 404);
  const list = await api(h, member, "GET", "/api/conversations");
  const listed = list.json<{ conversations: ConversationShape[] }>().conversations;
  assert.equal(
    listed.some((conversation) => conversation.id === conversationId),
    false,
    "removed conversation leaves the list",
  );
});

test("an admin who is not a member gets 404, not moderation read access", async (t) => {
  const h = await makeHarness();
  t.after(() => h.close());
  const owner = seedUser(h, { handle: "owner" });
  const admin = seedUser(h, { handle: "admin", isAdmin: true });
  const conversationId = await createGroup(h, owner, "Private", []);

  const read = await api(h, admin, "GET", `/api/conversations/${conversationId}/messages`);
  assert.equal(read.statusCode, 404);
  assert.equal(read.json<ErrorShape>().error.code, "not_found");
});

test("an unauthenticated request is rejected by the cookie check", async (t) => {
  const h = await makeHarness();
  t.after(() => h.close());
  const anonymous = await api(h, null, "GET", "/api/conversations");
  assert.equal(anonymous.statusCode, 401);
  assert.equal(anonymous.json<ErrorShape>().error.code, "unauthenticated");
});

test("DM creation is idempotent, including reversed arguments", async (t) => {
  const h = await makeHarness();
  t.after(() => h.close());
  const a = seedUser(h, { handle: "adam" });
  const b = seedUser(h, { handle: "bea" });

  const [first, second] = await Promise.all([
    api(h, a, "POST", "/api/conversations", { kind: "dm", userId: b.id }),
    api(h, a, "POST", "/api/conversations", { kind: "dm", userId: b.id }),
  ]);
  assert.equal(first.statusCode, 201);
  assert.equal(second.statusCode, 201);
  const firstId = first.json<{ conversation: ConversationShape }>().conversation.id;
  const secondId = second.json<{ conversation: ConversationShape }>().conversation.id;
  assert.equal(firstId, secondId);

  const reversed = await api(h, b, "POST", "/api/conversations", { kind: "dm", userId: a.id });
  assert.equal(reversed.json<{ conversation: ConversationShape }>().conversation.id, firstId);

  const row = h.db.get<{ count: number }>(
    `SELECT COUNT(*) AS count FROM conversations WHERE kind = 'dm'`,
  );
  assert.equal(row?.count, 1);
  const members = h.db.get<{ count: number }>(
    `SELECT COUNT(*) AS count FROM conversation_members WHERE conversation_id = ?`,
    firstId,
  );
  assert.equal(members?.count, 2);
});

test("the last owner cannot leave; promotion makes leaving possible", async (t) => {
  const h = await makeHarness();
  t.after(() => h.close());
  const owner = seedUser(h, { handle: "owner" });
  const member = seedUser(h, { handle: "member" });
  const conversationId = await createGroup(h, owner, "Owned", [member.id]);

  const blocked = await api(h, owner, "POST", `/api/conversations/${conversationId}/leave`);
  assert.equal(blocked.statusCode, 400);
  assert.equal(blocked.json<ErrorShape>().error.code, "last_owner");

  const promoted = await api(h, owner, "PATCH", `/api/conversations/${conversationId}`, {
    promote: [member.id],
  });
  assert.equal(promoted.statusCode, 200);
  const roles = promoted
    .json<{ conversation: ConversationShape }>()
    .conversation.members.map((row) => row.role);
  assert.deepEqual(roles.sort(), ["owner", "owner"]);

  const left = await api(h, owner, "POST", `/api/conversations/${conversationId}/leave`);
  assert.equal(left.statusCode, 200);
  const gone = await api(h, owner, "GET", `/api/conversations/${conversationId}/messages`);
  assert.equal(gone.statusCode, 404);

  const remaining = await api(h, member, "GET", "/api/conversations");
  const summary = remaining
    .json<{ conversations: ConversationShape[] }>()
    .conversations.find((conversation) => conversation.id === conversationId);
  assert.equal(summary?.role, "owner");
});

test("only a group owner renames; a non-owner is refused", async (t) => {
  const h = await makeHarness();
  t.after(() => h.close());
  const owner = seedUser(h, { handle: "owner" });
  const member = seedUser(h, { handle: "member" });
  const conversationId = await createGroup(h, owner, "Before", [member.id]);

  const refused = await api(h, member, "PATCH", `/api/conversations/${conversationId}`, {
    name: "After",
  });
  assert.equal(refused.statusCode, 403);
  assert.equal(refused.json<ErrorShape>().error.code, "forbidden");

  const renamed = await api(h, owner, "PATCH", `/api/conversations/${conversationId}`, {
    name: "After",
  });
  assert.equal(renamed.statusCode, 200);
  assert.equal(renamed.json<{ conversation: ConversationShape }>().conversation.name, "After");
});

test("channels: admin-only create, directory, post policy, archive is read-only", async (t) => {
  const h = await makeHarness();
  t.after(() => h.close());
  const admin = seedUser(h, { handle: "admin", isAdmin: true });
  const member = seedUser(h, { handle: "member" });

  const denied = await api(h, member, "POST", "/api/conversations", {
    kind: "channel",
    name: "General",
  });
  assert.equal(denied.statusCode, 403);
  assert.equal(denied.json<ErrorShape>().error.code, "forbidden");

  const created = await api(h, admin, "POST", "/api/conversations", {
    kind: "channel",
    name: "General",
  });
  assert.equal(created.statusCode, 201);
  const channel = created.json<{ conversation: ConversationShape }>().conversation;
  assert.equal(channel.postPolicy, "admins");
  const conversationId = channel.id;

  const directory = await api(h, member, "GET", "/api/channels");
  const entry = directory
    .json<{ channels: ConversationShape[] }>()
    .channels.find((row) => row.id === conversationId);
  assert.equal(entry?.joined, false, "a channel is listed before it is opened");

  const blocked = await api(h, member, "POST", `/api/conversations/${conversationId}/messages`, {
    body: "hello",
  });
  assert.equal(blocked.statusCode, 403);
  assert.equal(blocked.json<ErrorShape>().error.code, "post_forbidden");

  const opened = await api(h, member, "GET", `/api/conversations/${conversationId}/messages`);
  assert.equal(opened.statusCode, 200);
  const list = await api(h, member, "GET", "/api/conversations");
  const joined = list
    .json<{ conversations: ConversationShape[] }>()
    .conversations.find((row) => row.id === conversationId);
  assert.equal(joined?.joined, true, "opening the channel creates the membership row");
  assert.equal(joined?.unreadCount, 0, "unread starts where the channel was opened");

  const policy = await api(h, admin, "PATCH", `/api/conversations/${conversationId}`, {
    postPolicy: "everyone",
  });
  assert.equal(policy.statusCode, 200);
  assert.equal(
    policy.json<{ conversation: ConversationShape }>().conversation.postPolicy,
    "everyone",
  );
  const posted = await api(h, member, "POST", `/api/conversations/${conversationId}/messages`, {
    body: "now allowed",
  });
  assert.equal(posted.statusCode, 201);

  const archiveDenied = await api(h, member, "PATCH", `/api/conversations/${conversationId}`, {
    isArchived: true,
  });
  assert.equal(archiveDenied.statusCode, 403);
  const archived = await api(h, admin, "PATCH", `/api/conversations/${conversationId}`, {
    isArchived: true,
  });
  assert.equal(archived.statusCode, 200);
  assert.equal(
    archived.json<{ conversation: ConversationShape }>().conversation.isArchived,
    true,
  );

  const sendArchived = await api(h, member, "POST", `/api/conversations/${conversationId}/messages`, {
    body: "too late",
  });
  assert.equal(sendArchived.statusCode, 403);
  assert.equal(sendArchived.json<ErrorShape>().error.code, "archived");
  const readArchived = await api(h, member, "GET", `/api/conversations/${conversationId}/messages`);
  assert.equal(readArchived.statusCode, 200, "archived channels stay readable");

  const hidden = await api(h, member, "GET", "/api/channels");
  assert.equal(
    hidden
      .json<{ channels: ConversationShape[] }>()
      .channels.some((row) => row.id === conversationId),
    false,
    "the directory hides archived channels by default",
  );
  const withArchived = await api(h, member, "GET", "/api/channels?includeArchived=true");
  assert.equal(
    withArchived
      .json<{ channels: ConversationShape[] }>()
      .channels.some((row) => row.id === conversationId),
    true,
  );
});

test("a channel mention creates the membership row and an unread flag", async (t) => {
  const h = await makeHarness();
  t.after(() => h.close());
  const admin = seedUser(h, { handle: "admin", isAdmin: true });
  const carol = seedUser(h, { handle: "carol" });

  const created = await api(h, admin, "POST", "/api/conversations", {
    kind: "channel",
    name: "News",
  });
  const conversationId = created.json<{ conversation: ConversationShape }>().conversation.id;

  const sent = await api(h, admin, "POST", `/api/conversations/${conversationId}/messages`, {
    body: "@carol the deploy finished",
  });
  assert.equal(sent.statusCode, 201);
  const message = sent.json<{ message: MessageShape }>().message;
  assert.deepEqual(message.mentions, [carol.id]);

  const list = await api(h, carol, "GET", "/api/conversations");
  const channel = list
    .json<{ conversations: ConversationShape[] }>()
    .conversations.find((row) => row.id === conversationId);
  assert.equal(channel?.joined, true);
  assert.equal(channel?.unreadCount, 1);
  assert.equal(channel?.unreadMentions, 1);
});
