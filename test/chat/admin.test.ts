/**
 * Admin metadata (`D-54`): every group and channel, structure without message
 * text, and an ownership transfer that leaves exactly one owner.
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

interface AdminConversationShape {
  id: number;
  kind: string;
  name: string | null;
  owner: { id: number; handle: string; displayName: string } | null;
  members: { id: number; handle: string; displayName: string; role: string }[];
  createdAt: number;
  isArchived: boolean;
  postPolicy: string;
  messageCount: number;
  lastMessage?: unknown;
}

test("the admin metadata routes refuse a non-admin on both verbs", async (t) => {
  const h = await makeHarness();
  t.after(() => h.close());
  const plain = seedUser(h, { handle: "plain" });

  const list = await api(h, plain, "GET", "/api/admin/conversations");
  assert.equal(list.statusCode, 403);
  assert.equal(list.json<ErrorShape>().error.code, "forbidden");

  const transfer = await api(h, plain, "PATCH", "/api/admin/conversations/1/owner", {
    userId: plain.id,
  });
  assert.equal(transfer.statusCode, 403);
  assert.equal(transfer.json<ErrorShape>().error.code, "forbidden");
});

test("admin metadata lists groups and channels without message content", async (t) => {
  const h = await makeHarness();
  t.after(() => h.close());
  const admin = seedUser(h, { handle: "admin", isAdmin: true });
  const owner = seedUser(h, { handle: "owner" });
  const member = seedUser(h, { handle: "member" });

  const groupId = await createGroup(h, owner, "Backroom", [member.id]);
  const groupMessage = await api(h, owner, "POST", `/api/conversations/${groupId}/messages`, {
    body: "supersecret group body",
  });
  const channel = await api(h, admin, "POST", "/api/conversations", {
    kind: "channel",
    name: "Announcements",
  });
  const channelId = channel.json<{ conversation: ConversationShape }>().conversation.id;
  await api(h, admin, "POST", `/api/conversations/${channelId}/messages`, {
    body: "channel-secret body",
  });
  const dm = await api(h, owner, "POST", "/api/conversations", { kind: "dm", userId: member.id });
  const dmId = dm.json<{ conversation: ConversationShape }>().conversation.id;

  const listed = await api(h, admin, "GET", "/api/admin/conversations");
  assert.equal(listed.statusCode, 200);
  const entries = listed.json<{ conversations: AdminConversationShape[] }>().conversations;
  const byId = new Map(entries.map((entry) => [entry.id, entry]));

  const group = byId.get(groupId);
  assert.ok(group);
  assert.equal(group.kind, "group");
  assert.equal(group.name, "Backroom");
  assert.equal(group.owner?.id, owner.id);
  assert.deepEqual(Object.keys(group.owner ?? {}).sort(), ["displayName", "handle", "id"]);
  assert.deepEqual(
    group.members.map((row) => [row.id, row.role]).sort(),
    [
      [owner.id, "owner"],
      [member.id, "member"],
    ].sort(),
  );
  assert.deepEqual(Object.keys(group).sort(), [
    "createdAt",
    "id",
    "isArchived",
    "kind",
    "members",
    "messageCount",
    "name",
    "owner",
    "postPolicy",
  ]);
  assert.equal(typeof group.createdAt, "number");
  assert.equal(group.isArchived, false);
  assert.equal(group.postPolicy, "everyone");
  assert.equal(group.messageCount, 1);
  assert.equal(group.lastMessage, undefined);

  const channelEntry = byId.get(channelId);
  assert.ok(channelEntry);
  assert.equal(channelEntry.kind, "channel");
  assert.equal(channelEntry.postPolicy, "admins");
  assert.equal(channelEntry.messageCount, 1);
  assert.equal(channelEntry.owner?.id, admin.id);
  assert.equal(byId.has(dmId), false, "DMs are not admin metadata");

  assert.equal(listed.body.includes("supersecret"), false);
  assert.equal(listed.body.includes("channel-secret"), false);

  // `D-10`: a deleted message is not even counted.
  const messageId = groupMessage.json<{ message: MessageShape }>().message.id;
  await api(h, owner, "DELETE", `/api/messages/${messageId}`);
  const again = await api(h, admin, "GET", "/api/admin/conversations");
  const recounted = again
    .json<{ conversations: AdminConversationShape[] }>()
    .conversations.find((entry) => entry.id === groupId);
  assert.equal(recounted?.messageCount, 0);
});

test("ownership transfer needs a member and moves the removal right", async (t) => {
  const h = await makeHarness();
  t.after(() => h.close());
  const admin = seedUser(h, { handle: "admin", isAdmin: true });
  const owner = seedUser(h, { handle: "owner" });
  const member = seedUser(h, { handle: "member" });
  const third = seedUser(h, { handle: "third" });
  const outsider = seedUser(h, { handle: "outsider" });
  const conversationId = await createGroup(h, owner, "Crew", [member.id, third.id]);

  const transferred = await api(
    h,
    admin,
    "PATCH",
    `/api/admin/conversations/${conversationId}/owner`,
    { userId: member.id },
  );
  assert.equal(transferred.statusCode, 200);
  const updated = transferred.json<{ conversation: AdminConversationShape }>().conversation;
  assert.equal(updated.owner?.id, member.id);
  assert.deepEqual(
    updated.members.filter((row) => row.role === "owner").map((row) => row.id),
    [member.id],
    "exactly one owner",
  );
  assert.equal(
    updated.members.find((row) => row.id === owner.id)?.role,
    "member",
    "the previous owner is a plain member",
  );

  const oldOwnerRemoval = await api(h, owner, "PATCH", `/api/conversations/${conversationId}`, {
    remove: [third.id],
  });
  assert.equal(oldOwnerRemoval.statusCode, 403, "the old owner lost the removal right");

  const newOwnerRemoval = await api(h, member, "PATCH", `/api/conversations/${conversationId}`, {
    remove: [third.id],
  });
  assert.equal(newOwnerRemoval.statusCode, 200, "the new owner gained it");

  const notAMember = await api(
    h,
    admin,
    "PATCH",
    `/api/admin/conversations/${conversationId}/owner`,
    { userId: outsider.id },
  );
  assert.equal(notAMember.statusCode, 400);
  assert.equal(notAMember.json<ErrorShape>().error.code, "invalid_member");

  const missing = await api(
    h,
    admin,
    "PATCH",
    "/api/admin/conversations/999999/owner",
    { userId: member.id },
  );
  assert.equal(missing.statusCode, 404);

  const dm = await api(h, owner, "POST", "/api/conversations", { kind: "dm", userId: member.id });
  const dmId = dm.json<{ conversation: ConversationShape }>().conversation.id;
  const dmTransfer = await api(
    h,
    admin,
    "PATCH",
    `/api/admin/conversations/${dmId}/owner`,
    { userId: owner.id },
  );
  assert.equal(dmTransfer.statusCode, 400);
  assert.equal(dmTransfer.json<ErrorShape>().error.code, "not_supported");
});
