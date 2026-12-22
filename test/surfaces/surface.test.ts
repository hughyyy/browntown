/**
 * Channel surface view, topic validation/permissions and background bytes
 * (`FR-55`, `FR-56`).
 */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { api, createGroup, seedUser, type ErrorShape } from "../chat/helpers.js";
import { createChannel, makeSurfaceHarness, multipart, png } from "./helpers.js";

interface SurfaceShape {
  topic: string | null;
  backgroundUrl: string | null;
}

test("surface defaults to null and non-members get 404 on a private group", async (t) => {
  const h = await makeSurfaceHarness();
  t.after(() => h.close());
  const owner = seedUser(h, { handle: "owner" });
  const member = seedUser(h, { handle: "member" });
  const outsider = seedUser(h, { handle: "outsider" });
  const groupId = await createGroup(h, owner, "Crew", [member.id]);

  const initial = await api(h, member, "GET", `/api/conversations/${groupId}/surface`);
  assert.equal(initial.statusCode, 200);
  assert.deepEqual(initial.json<SurfaceShape>(), { topic: null, backgroundUrl: null });

  const hidden = await api(h, outsider, "GET", `/api/conversations/${groupId}/surface`);
  assert.equal(hidden.statusCode, 404);
  assert.equal(hidden.json<ErrorShape>().error.code, "not_found");

  const unknown = await api(h, owner, "GET", "/api/conversations/99999/surface");
  assert.equal(unknown.statusCode, 404);
});

test("topic writes: channel owner or admin only, 140 chars, null clears", async (t) => {
  const h = await makeSurfaceHarness();
  t.after(() => h.close());
  const admin = seedUser(h, { handle: "admin", isAdmin: true });
  const owner = seedUser(h, { handle: "chanowner" });
  const member = seedUser(h, { handle: "member" });
  const channelId = await createChannel(h, admin, "Announcements");

  // A non-admin channel owner (owner membership role).
  h.db.run(
    `INSERT INTO conversation_members (conversation_id, user_id, role, joined_at)
     VALUES (?, ?, 'owner', ?)`,
    channelId,
    owner.id,
    Date.now(),
  );

  const memberDenied = await api(h, member, "PATCH", `/api/conversations/${channelId}/topic`, {
    topic: "nope",
  });
  assert.equal(memberDenied.statusCode, 403);
  assert.equal(memberDenied.json<ErrorShape>().error.code, "forbidden");

  const ownerSet = await api(h, owner, "PATCH", `/api/conversations/${channelId}/topic`, {
    topic: "  Release notes  ",
  });
  assert.equal(ownerSet.statusCode, 200);
  assert.deepEqual(ownerSet.json<SurfaceShape>(), {
    topic: "Release notes",
    backgroundUrl: null,
  });

  const adminSet = await api(h, admin, "PATCH", `/api/conversations/${channelId}/topic`, {
    topic: "Ship it",
  });
  assert.equal(adminSet.statusCode, 200);
  assert.equal(adminSet.json<SurfaceShape>().topic, "Ship it");

  const cleared = await api(h, owner, "PATCH", `/api/conversations/${channelId}/topic`, {
    topic: null,
  });
  assert.equal(cleared.statusCode, 200);
  assert.equal(cleared.json<SurfaceShape>().topic, null);

  const exact = await api(h, owner, "PATCH", `/api/conversations/${channelId}/topic`, {
    topic: "x".repeat(140),
  });
  assert.equal(exact.statusCode, 200);

  const tooLong = await api(h, owner, "PATCH", `/api/conversations/${channelId}/topic`, {
    topic: "x".repeat(141),
  });
  assert.equal(tooLong.statusCode, 400);
  assert.equal(tooLong.json<ErrorShape>().error.code, "invalid_topic");

  // A group member cannot use the channel-only surface routes.
  const groupId = await createGroup(h, owner, "Group", [member.id]);
  const groupTopic = await api(h, owner, "PATCH", `/api/conversations/${groupId}/topic`, {
    topic: "not a channel",
  });
  assert.equal(groupTopic.statusCode, 400);
  assert.equal(groupTopic.json<ErrorShape>().error.code, "not_channel");
});

test("background upload, serve headers, replace and clear with authz", async (t) => {
  const h = await makeSurfaceHarness();
  t.after(() => h.close());
  const admin = seedUser(h, { handle: "admin", isAdmin: true });
  const owner = seedUser(h, { handle: "chanowner" });
  const member = seedUser(h, { handle: "member" });
  const groupOwner = seedUser(h, { handle: "groupowner" });
  const outsider = seedUser(h, { handle: "outsider" });
  const channelId = await createChannel(h, admin, "Gallery");

  h.db.run(
    `INSERT INTO conversation_members (conversation_id, user_id, role, joined_at)
     VALUES (?, ?, 'owner', ?)`,
    channelId,
    owner.id,
    Date.now(),
  );

  const upload = async (user: typeof owner, data: Buffer) => {
    const form = multipart(data);
    return h.app.inject({
      method: "POST",
      url: `/api/conversations/${channelId}/background`,
      headers: { cookie: user.cookie, "content-type": form.contentType },
      payload: form.body,
    });
  };

  const denied = await upload(member, await png("#ff0000"));
  assert.equal(denied.statusCode, 403);
  assert.equal(denied.json<ErrorShape>().error.code, "forbidden");

  const stored = await upload(owner, await png("#00aaee"));
  assert.equal(stored.statusCode, 200, stored.body);
  const surface = stored.json<SurfaceShape>();
  assert.equal(surface.backgroundUrl, `/api/conversations/${channelId}/background`);

  const keyAfterFirst = h.db.get<{ background_key: string | null }>(
    `SELECT background_key FROM conversations WHERE id = ?`,
    channelId,
  )?.background_key;
  assert.ok(typeof keyAfterFirst === "string");
  assert.equal(existsSync(join(h.dir, "media", keyAfterFirst)), true);

  const served = await api(h, member, "GET", `/api/conversations/${channelId}/background`);
  assert.equal(served.statusCode, 200);
  assert.equal(served.headers["content-type"], "image/webp");
  assert.equal(served.headers["x-content-type-options"], "nosniff");
  assert.equal(served.headers["cache-control"], "private, max-age=31536000, immutable");
  assert.ok(served.rawPayload.byteLength > 0);

  // Any active user may read a channel (`D-03`), even without a member row.
  const outsiderRead = await api(h, outsider, "GET", `/api/conversations/${channelId}/background`);
  assert.equal(outsiderRead.statusCode, 200);

  // Replacing removes the previous files.
  const replaced = await upload(admin, await png("#22cc55"));
  assert.equal(replaced.statusCode, 200);
  const keyAfterSecond = h.db.get<{ background_key: string | null }>(
    `SELECT background_key FROM conversations WHERE id = ?`,
    channelId,
  )?.background_key;
  assert.ok(typeof keyAfterSecond === "string");
  assert.notEqual(keyAfterSecond, keyAfterFirst);
  assert.equal(existsSync(join(h.dir, "media", keyAfterFirst)), false);

  const memberDelete = await api(h, member, "DELETE", `/api/conversations/${channelId}/background`);
  assert.equal(memberDelete.statusCode, 403);

  const cleared = await api(h, owner, "DELETE", `/api/conversations/${channelId}/background`);
  assert.equal(cleared.statusCode, 200);
  assert.deepEqual(cleared.json<SurfaceShape>(), { topic: null, backgroundUrl: null });
  assert.equal(existsSync(join(h.dir, "media", keyAfterSecond)), false);

  const gone = await api(h, member, "GET", `/api/conversations/${channelId}/background`);
  assert.equal(gone.statusCode, 404);

  // Non-multipart, non-image and oversized uploads keep the shared error codes.
  const json = await api(h, owner, "POST", `/api/conversations/${channelId}/background`);
  assert.equal(json.statusCode, 415);
  assert.equal(json.json<ErrorShape>().error.code, "unsupported_media_type");

  const fakeForm = multipart(Buffer.from("nope"));
  const fake = await h.app.inject({
    method: "POST",
    url: `/api/conversations/${channelId}/background`,
    headers: { cookie: owner.cookie, "content-type": fakeForm.contentType },
    payload: fakeForm.body,
  });
  assert.equal(fake.statusCode, 415);
  assert.equal(fake.json<ErrorShape>().error.code, "unsupported_image");

  const big = multipart(Buffer.alloc(5 * 1024 * 1024 + 1, 7));
  const oversized = await h.app.inject({
    method: "POST",
    url: `/api/conversations/${channelId}/background`,
    headers: { cookie: owner.cookie, "content-type": big.contentType },
    payload: big.body,
  });
  assert.equal(oversized.statusCode, 413);
  assert.equal(oversized.json<ErrorShape>().error.code, "payload_too_large");

  // A private group still answers 404 to a non-member.
  const groupId = await createGroup(h, groupOwner, "Private", []);
  const groupSurface = await api(h, outsider, "GET", `/api/conversations/${groupId}/surface`);
  assert.equal(groupSurface.statusCode, 404);
});
