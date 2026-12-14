/**
 * Conversation avatars (`FR-11`, `FR-12`): owner/admin writes, membership-checked
 * reads, and the old file removed when bytes are replaced.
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
  type Harness,
} from "./helpers.js";

function multipart(data: Buffer, filename: string, contentType: string) {
  const boundary = "----browntown-avatar-boundary";
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\n` +
      `Content-Type: ${contentType}\r\n\r\n`,
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  return {
    body: Buffer.concat([head, data, tail]),
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

async function png(colour: string): Promise<Buffer> {
  return sharp({ create: { width: 400, height: 400, channels: 3, background: colour } })
    .png()
    .toBuffer();
}

function avatarKey(harness: Harness, conversationId: number): string | null {
  const row = harness.db.get<{ avatar_key: string | null }>(
    `SELECT avatar_key FROM conversations WHERE id = ?`,
    conversationId,
  );
  return row?.avatar_key ?? null;
}

test("a group owner sets an avatar; members read it; non-members get 404", async (t) => {
  const h = await makeHarness();
  t.after(() => h.close());
  const owner = seedUser(h, { handle: "owner" });
  const member = seedUser(h, { handle: "member" });
  const outsider = seedUser(h, { handle: "outsider" });
  const conversationId = await createGroup(h, owner, "Crew", [member.id]);

  const unset = await api(h, owner, "GET", `/api/conversations/${conversationId}/avatar`);
  assert.equal(unset.statusCode, 404);

  const upload = multipart(await png("#3366ff"), "crew.png", "image/png");
  const denied = await h.app.inject({
    method: "POST",
    url: `/api/conversations/${conversationId}/avatar`,
    headers: { cookie: member.cookie, "content-type": upload.contentType },
    payload: upload.body,
  });
  assert.equal(denied.statusCode, 403);
  assert.equal(denied.json<ErrorShape>().error.code, "forbidden");

  const stored = await h.app.inject({
    method: "POST",
    url: `/api/conversations/${conversationId}/avatar`,
    headers: { cookie: owner.cookie, "content-type": upload.contentType },
    payload: upload.body,
  });
  assert.equal(stored.statusCode, 200);
  assert.equal(
    stored.json<{ conversation: ConversationShape }>().conversation.avatarUrl,
    `/api/conversations/${conversationId}/avatar`,
  );

  const list = await api(h, member, "GET", "/api/conversations");
  const summary = list
    .json<{ conversations: ConversationShape[] }>()
    .conversations.find((conversation) => conversation.id === conversationId);
  assert.equal(summary?.avatarUrl, `/api/conversations/${conversationId}/avatar`);

  const served = await api(h, member, "GET", `/api/conversations/${conversationId}/avatar`);
  assert.equal(served.statusCode, 200);
  assert.equal(served.headers["content-type"], "image/webp");
  assert.equal(served.headers["x-content-type-options"], "nosniff");
  assert.equal(served.headers["cache-control"], "private, max-age=31536000, immutable");
  assert.ok(served.rawPayload.byteLength > 0);

  const hidden = await api(h, outsider, "GET", `/api/conversations/${conversationId}/avatar`);
  assert.equal(hidden.statusCode, 404);
  assert.equal(hidden.json<ErrorShape>().error.code, "not_found");
});

test("replacing an avatar deletes the file it replaced", async (t) => {
  const h = await makeHarness();
  t.after(() => h.close());
  const owner = seedUser(h, { handle: "owner" });
  const conversationId = await createGroup(h, owner, "Replace", []);

  const first = multipart(await png("#3366ff"), "one.png", "image/png");
  const uploaded = await h.app.inject({
    method: "POST",
    url: `/api/conversations/${conversationId}/avatar`,
    headers: { cookie: owner.cookie, "content-type": first.contentType },
    payload: first.body,
  });
  assert.equal(uploaded.statusCode, 200);
  const firstKey = avatarKey(h, conversationId);
  assert.ok(typeof firstKey === "string");
  assert.equal(existsSync(join(h.dir, "media", firstKey ?? "")), true);

  const second = multipart(await png("#ff6633"), "two.png", "image/png");
  const replaced = await h.app.inject({
    method: "POST",
    url: `/api/conversations/${conversationId}/avatar`,
    headers: { cookie: owner.cookie, "content-type": second.contentType },
    payload: second.body,
  });
  assert.equal(replaced.statusCode, 200);
  const secondKey = avatarKey(h, conversationId);
  assert.notEqual(secondKey, firstKey);
  assert.equal(existsSync(join(h.dir, "media", firstKey ?? "")), false);
  assert.equal(await h.media.openMedia(firstKey ?? ""), null);
  assert.equal(existsSync(join(h.dir, "media", secondKey ?? "")), true);

  const served = await api(h, owner, "GET", `/api/conversations/${conversationId}/avatar`);
  assert.equal(served.statusCode, 200);
});

test("a channel avatar is admin-only to set and readable by any registered user", async (t) => {
  const h = await makeHarness();
  t.after(() => h.close());
  const admin = seedUser(h, { handle: "admin", isAdmin: true });
  const member = seedUser(h, { handle: "member" });
  const created = await api(h, admin, "POST", "/api/conversations", {
    kind: "channel",
    name: "General",
  });
  const conversationId = created.json<{ conversation: ConversationShape }>().conversation.id;

  const upload = multipart(await png("#22aa66"), "general.png", "image/png");
  const denied = await h.app.inject({
    method: "POST",
    url: `/api/conversations/${conversationId}/avatar`,
    headers: { cookie: member.cookie, "content-type": upload.contentType },
    payload: upload.body,
  });
  assert.equal(denied.statusCode, 403);

  const stored = await h.app.inject({
    method: "POST",
    url: `/api/conversations/${conversationId}/avatar`,
    headers: { cookie: admin.cookie, "content-type": upload.contentType },
    payload: upload.body,
  });
  assert.equal(stored.statusCode, 200);

  // Channels are readable by every registered user (`D-03`), member row or not.
  const served = await api(h, member, "GET", `/api/conversations/${conversationId}/avatar`);
  assert.equal(served.statusCode, 200);
  assert.equal(served.headers["content-type"], "image/webp");
});

test("avatar uploads reject non-multipart, non-image and oversized bodies", async (t) => {
  const h = await makeHarness();
  t.after(() => h.close());
  const owner = seedUser(h, { handle: "owner" });
  const other = seedUser(h, { handle: "other" });
  const conversationId = await createGroup(h, owner, "Bytes", []);

  const json = await api(h, owner, "POST", `/api/conversations/${conversationId}/avatar`);
  assert.equal(json.statusCode, 415);
  assert.equal(json.json<ErrorShape>().error.code, "unsupported_media_type");

  const fake = multipart(Buffer.from("not an image at all"), "avatar.png", "image/png");
  const rejected = await h.app.inject({
    method: "POST",
    url: `/api/conversations/${conversationId}/avatar`,
    headers: { cookie: owner.cookie, "content-type": fake.contentType },
    payload: fake.body,
  });
  assert.equal(rejected.statusCode, 415);
  assert.equal(rejected.json<ErrorShape>().error.code, "unsupported_image");

  const big = multipart(
    Buffer.alloc(5 * 1024 * 1024 + 1, 7),
    "huge.png",
    "image/png",
  );
  const oversized = await h.app.inject({
    method: "POST",
    url: `/api/conversations/${conversationId}/avatar`,
    headers: { cookie: owner.cookie, "content-type": big.contentType },
    payload: big.body,
  });
  assert.equal(oversized.statusCode, 413);
  assert.equal(oversized.json<ErrorShape>().error.code, "payload_too_large");

  const dm = await api(h, owner, "POST", "/api/conversations", { kind: "dm", userId: other.id });
  const dmId = dm.json<{ conversation: ConversationShape }>().conversation.id;
  const dmUpload = multipart(await png("#8844ff"), "dm.png", "image/png");
  const dmDenied = await h.app.inject({
    method: "POST",
    url: `/api/conversations/${dmId}/avatar`,
    headers: { cookie: owner.cookie, "content-type": dmUpload.contentType },
    payload: dmUpload.body,
  });
  assert.equal(dmDenied.statusCode, 403);
});
