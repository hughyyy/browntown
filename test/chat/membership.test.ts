/**
 * Group membership under `D-53` / `FR-12`: solo groups, open adding, owner- or
 * admin-only removal, no promotion path, and leaving — including the last
 * member, which destroys the group and its files.
 */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import sharp from "sharp";
import {
  api,
  createGroup,
  makeHarness,
  seedUser,
  type ConversationShape,
  type ErrorShape,
} from "./helpers.js";

async function png(colour: string): Promise<Buffer> {
  return sharp({ create: { width: 64, height: 64, channels: 3, background: colour } })
    .png()
    .toBuffer();
}

test("a group can hold only its creator, and any member can add people", async (t) => {
  const h = await makeHarness();
  t.after(() => h.close());
  const owner = seedUser(h, { handle: "owner" });
  const member = seedUser(h, { handle: "member" });
  const newcomer = seedUser(h, { handle: "newcomer" });

  const solo = await api(h, owner, "POST", "/api/conversations", {
    kind: "group",
    name: "Solo",
  });
  assert.equal(solo.statusCode, 201);
  const soloSummary = solo.json<{ conversation: ConversationShape }>().conversation;
  assert.deepEqual(
    soloSummary.members.map((row) => [row.id, row.role]),
    [[owner.id, "owner"]],
  );

  const conversationId = await createGroup(h, owner, "Crew", [member.id]);
  const added = await api(h, member, "PATCH", `/api/conversations/${conversationId}`, {
    add: [newcomer.id],
  });
  assert.equal(added.statusCode, 200, "a plain member may add");
  const roles = new Map(
    added
      .json<{ conversation: ConversationShape }>()
      .conversation.members.map((row) => [row.id, row.role]),
  );
  assert.equal(roles.get(owner.id), "owner");
  assert.equal(roles.get(member.id), "member");
  assert.equal(roles.get(newcomer.id), "member");
});

test("removal is owner-only; members and site admins are refused; outsiders get 404", async (t) => {
  const h = await makeHarness();
  t.after(() => h.close());
  const owner = seedUser(h, { handle: "owner" });
  const member = seedUser(h, { handle: "member" });
  const other = seedUser(h, { handle: "other" });
  const admin = seedUser(h, { handle: "admin", isAdmin: true });
  const outsiderAdmin = seedUser(h, { handle: "outsider", isAdmin: true });
  const conversationId = await createGroup(h, owner, "Crew", [
    member.id,
    other.id,
    admin.id,
  ]);

  const memberRefused = await api(h, member, "PATCH", `/api/conversations/${conversationId}`, {
    remove: [other.id],
  });
  assert.equal(memberRefused.statusCode, 403);
  assert.equal(memberRefused.json<ErrorShape>().error.code, "forbidden");

  const selfRemoval = await api(h, owner, "PATCH", `/api/conversations/${conversationId}`, {
    remove: [owner.id],
  });
  assert.equal(selfRemoval.statusCode, 409, "self-removal is leave's job");

  const ownerRemoved = await api(h, owner, "PATCH", `/api/conversations/${conversationId}`, {
    remove: [other.id],
  });
  assert.equal(ownerRemoved.statusCode, 200);
  assert.equal(
    ownerRemoved
      .json<{ conversation: ConversationShape }>()
      .conversation.members.some((row) => row.id === other.id),
    false,
  );

  const adminRefused = await api(h, admin, "PATCH", `/api/conversations/${conversationId}`, {
    remove: [member.id],
  });
  assert.equal(
    adminRefused.statusCode,
    403,
    "a site admin who is a member gets no removal exception",
  );

  const outsider = await api(h, outsiderAdmin, "PATCH", `/api/conversations/${conversationId}`, {
    remove: [admin.id],
  });
  assert.equal(outsider.statusCode, 404, "a non-member admin has no path in");
  assert.equal(outsider.json<ErrorShape>().error.code, "not_found");
});

test("the promote field is gone", async (t) => {
  const h = await makeHarness();
  t.after(() => h.close());
  const owner = seedUser(h, { handle: "owner" });
  const member = seedUser(h, { handle: "member" });
  const conversationId = await createGroup(h, owner, "NoPromote", [member.id]);

  const promoted = await api(h, owner, "PATCH", `/api/conversations/${conversationId}`, {
    promote: [member.id],
  });
  assert.equal(promoted.statusCode, 400);
  assert.equal(promoted.json<ErrorShape>().error.code, "validation");
});

test("the last member's leave deletes the group, its rows and its files", async (t) => {
  const h = await makeHarness();
  t.after(() => h.close());
  const owner = seedUser(h, { handle: "owner" });
  const conversationId = await createGroup(h, owner, "LastOne", []);

  const stored = await h.media.putImage(await png("#3366ff"), "photo");
  const attachment = h.db.run(
    `INSERT INTO attachments
       (message_id, uploaded_by, kind, storage_key, mime, bytes, width, height, created_at)
     VALUES (NULL, ?, 'image', ?, ?, ?, ?, ?, ?)`,
    owner.id,
    stored.key,
    stored.mime,
    stored.bytes,
    stored.width,
    stored.height,
    Date.now(),
  );
  const sent = await api(h, owner, "POST", `/api/conversations/${conversationId}/messages`, {
    attachmentIds: [Number(attachment.lastInsertRowid)],
  });
  assert.equal(sent.statusCode, 201);
  assert.equal(typeof stored.thumbKey, "string");
  const mainPath = join(h.dir, "media", stored.key);
  const thumbPath = join(h.dir, "media", stored.thumbKey ?? "");
  assert.equal(existsSync(mainPath), true);
  assert.equal(existsSync(thumbPath), true);

  const left = await api(h, owner, "POST", `/api/conversations/${conversationId}/leave`);
  assert.equal(left.statusCode, 200);
  assert.deepEqual(left.json(), { kind: "group", deleted: true });

  const gone = await api(h, owner, "GET", `/api/conversations/${conversationId}/messages`);
  assert.equal(gone.statusCode, 404);
  const conversations = h.db.get<{ count: number }>(
    `SELECT COUNT(*) AS count FROM conversations WHERE id = ?`,
    conversationId,
  );
  assert.equal(conversations?.count, 0);
  const messages = h.db.get<{ count: number }>(
    `SELECT COUNT(*) AS count FROM messages WHERE conversation_id = ?`,
    conversationId,
  );
  assert.equal(messages?.count, 0);
  const attachments = h.db.get<{ count: number }>(
    `SELECT COUNT(*) AS count FROM attachments WHERE storage_key = ?`,
    stored.key,
  );
  assert.equal(attachments?.count, 0, "cascade removed the attachment row");
  assert.equal(existsSync(mainPath), false, "the stored image was unlinked");
  assert.equal(existsSync(thumbPath), false, "its thumbnail too");
});

test("leaving with members remaining leaves no owner and the group keeps working", async (t) => {
  const h = await makeHarness();
  t.after(() => h.close());
  const owner = seedUser(h, { handle: "owner" });
  const member = seedUser(h, { handle: "member" });
  const newcomer = seedUser(h, { handle: "newcomer" });
  const conversationId = await createGroup(h, owner, "Crew", [member.id]);

  const left = await api(h, owner, "POST", `/api/conversations/${conversationId}/leave`);
  assert.equal(left.statusCode, 200);
  assert.deepEqual(left.json(), { kind: "group", deleted: false });

  const gone = await api(h, owner, "GET", `/api/conversations/${conversationId}/messages`);
  assert.equal(gone.statusCode, 404);

  const list = await api(h, member, "GET", "/api/conversations");
  const summary = list
    .json<{ conversations: ConversationShape[] }>()
    .conversations.find((conversation) => conversation.id === conversationId);
  assert.equal(summary?.role, "member");
  assert.deepEqual(
    summary?.members.map((row) => row.role),
    ["member"],
    "the group has no owner left",
  );

  const sent = await api(h, member, "POST", `/api/conversations/${conversationId}/messages`, {
    body: "still here",
  });
  assert.equal(sent.statusCode, 201);
  const added = await api(h, member, "PATCH", `/api/conversations/${conversationId}`, {
    add: [newcomer.id],
  });
  assert.equal(added.statusCode, 200);

  const removeRefused = await api(h, member, "PATCH", `/api/conversations/${conversationId}`, {
    remove: [newcomer.id],
  });
  assert.equal(removeRefused.statusCode, 403, "no owner and no admin: removal stays closed");
});
