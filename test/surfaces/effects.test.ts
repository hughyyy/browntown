/**
 * `applyEffect` for all seven catalogue kinds plus invalid parameters and the
 * channel/media/user rules (`FR-59`, `D-58`, `D-62`).
 */
import assert from "node:assert/strict";
import test from "node:test";
import { AppError } from "../../src/server/errors.js";
import { insertDraftAttachment } from "../../src/server/media/attachments.js";
import { applyEffect } from "../../src/server/surfaces/effects.js";
import { createGroup, seedUser, type Harness } from "../chat/helpers.js";
import { captureLogger, createChannel, makeSurfaceHarness } from "./helpers.js";

async function rejectsWith(
  promise: () => void,
  code: string,
): Promise<void> {
  assert.throws(promise, (error: unknown) => {
    assert.ok(error instanceof AppError, `expected AppError, got ${String(error)}`);
    assert.equal(error.code, code);
    return true;
  });
}

function attachment(
  h: Harness,
  uploadedBy: number,
  kind: "image" | "gif" | "voice",
  createdAt: number,
): { id: number; storageKey: string } {
  const storageKey = `202612/${kind}-${createdAt}.webp`;
  const id = insertDraftAttachment(
    h.db,
    { uploadedBy, kind, storageKey, mime: "image/webp", bytes: 10 },
    createdAt,
  );
  return { id, storageKey };
}

test("channel effects: background, clear and topic with channel/media validation", async (t) => {
  const h = await makeSurfaceHarness();
  t.after(() => h.close());
  const admin = seedUser(h, { handle: "admin", isAdmin: true });
  const alice = seedUser(h, { handle: "alice" });
  const bob = seedUser(h, { handle: "bob" });
  const channelId = await createChannel(h, admin, "News");
  const groupId = await createGroup(h, admin, "Group", [alice.id]);
  const now = Date.now();
  const capture = captureLogger();
  const logger = capture.logger;

  const recent = attachment(h, alice.id, "image", now - 1_000);
  applyEffect(h.db, h.hub, "set_channel_background", {
    channelId,
    mediaId: recent.id,
  }, now, logger);
  assert.equal(
    h.db.get<{ background_key: string | null }>(
      `SELECT background_key FROM conversations WHERE id = ?`,
      channelId,
    )?.background_key,
    recent.storageKey,
  );

  applyEffect(h.db, h.hub, "clear_channel_background", { channelId }, now, logger);
  assert.equal(
    h.db.get<{ background_key: string | null }>(
      `SELECT background_key FROM conversations WHERE id = ?`,
      channelId,
    )?.background_key,
    null,
  );

  applyEffect(h.db, h.hub, "set_channel_topic", { channelId, topic: "  Big news  " }, now, logger);
  assert.equal(
    h.db.get<{ topic: string | null }>(`SELECT topic FROM conversations WHERE id = ?`, channelId)
      ?.topic,
    "Big news",
  );
  applyEffect(h.db, h.hub, "set_channel_topic", { channelId, topic: null }, now, logger);
  assert.equal(
    h.db.get<{ topic: string | null }>(`SELECT topic FROM conversations WHERE id = ?`, channelId)
      ?.topic,
    null,
  );

  assert.deepEqual(capture.events, [
    "channel.background_set",
    "channel.background_cleared",
    "channel.topic_set",
    "channel.topic_set",
  ]);

  // An old attachment is allowed only for its uploader (the proposer).
  const old = attachment(h, bob.id, "image", now - 48 * 3_600_000);
  assert.throws(
    () => applyEffect(h.db, h.hub, "set_channel_background", { channelId, mediaId: old.id }, now),
    (error: unknown) => error instanceof AppError && error.code === "invalid_media",
  );
  applyEffect(
    h.db,
    h.hub,
    "set_channel_background",
    { channelId, mediaId: old.id },
    now,
    { logger, proposerId: bob.id },
  );
  const viaParams = attachment(h, bob.id, "image", now - 48 * 3_600_000);
  applyEffect(
    h.db,
    h.hub,
    "set_channel_background",
    { channelId, mediaId: viaParams.id, proposedBy: bob.id },
    now,
  );

  // Non-image media and channel-kind violations are refused.
  const gif = attachment(h, alice.id, "image", now - 1_000);
  h.db.run(`UPDATE attachments SET kind = 'gif' WHERE id = ?`, gif.id);
  await rejectsWith(
    () => applyEffect(h.db, h.hub, "set_channel_background", { channelId, mediaId: gif.id }, now),
    "invalid_media",
  );
  await rejectsWith(
    () => applyEffect(h.db, h.hub, "set_channel_background", { channelId, mediaId: 99999 }, now),
    "invalid_media",
  );
  await rejectsWith(
    () => applyEffect(h.db, h.hub, "set_channel_topic", { channelId: groupId, topic: "x" }, now),
    "not_channel",
  );
  await rejectsWith(
    () => applyEffect(h.db, h.hub, "set_channel_topic", { channelId: 99999, topic: "x" }, now),
    "channel_not_found",
  );
  await rejectsWith(
    () => applyEffect(h.db, h.hub, "set_channel_topic", { channelId, topic: "x".repeat(141) }, now),
    "invalid_topic",
  );
  await rejectsWith(
    () => applyEffect(h.db, h.hub, "clear_channel_background", { channelId: "1" }, now),
    "invalid_channel_id",
  );
});

test("member effects: flair, suppression, overwrite and voice", async (t) => {
  const h = await makeSurfaceHarness();
  t.after(() => h.close());
  const admin = seedUser(h, { handle: "admin", isAdmin: true });
  const alice = seedUser(h, { handle: "alice" });
  const now = Date.now();
  const capture = captureLogger();
  const logger = capture.logger;

  applyEffect(h.db, h.hub, "set_member_flair", { userId: alice.id, flair: "  Star  " }, now, logger);
  assert.equal(
    h.db.get<{ flair: string | null }>(`SELECT flair FROM users WHERE id = ?`, alice.id)?.flair,
    "Star",
  );
  applyEffect(h.db, h.hub, "set_member_flair", { userId: alice.id, flair: null }, now, logger);
  assert.equal(
    h.db.get<{ flair: string | null }>(`SELECT flair FROM users WHERE id = ?`, alice.id)?.flair,
    null,
  );

  applyEffect(h.db, h.hub, "suppress_member_flair", { userId: alice.id }, now, logger);
  const suppressed = h.db.get<{ kind: string; flair: string | null; expires_at: number }>(
    `SELECT kind, flair, expires_at FROM flair_overrides WHERE user_id = ?`,
    alice.id,
  );
  assert.deepEqual(suppressed, {
    kind: "suppress",
    flair: null,
    expires_at: now + 8 * 3_600_000,
  });

  applyEffect(
    h.db,
    h.hub,
    "overwrite_member_flair",
    { userId: alice.id, flair: "Champ", durationHours: 2 },
    now,
    logger,
  );
  const overwritten = h.db.get<{ kind: string; flair: string | null; expires_at: number }>(
    `SELECT kind, flair, expires_at FROM flair_overrides WHERE user_id = ?`,
    alice.id,
  );
  assert.deepEqual(overwritten, {
    kind: "overwrite",
    flair: "Champ",
    expires_at: now + 2 * 3_600_000,
  });

  applyEffect(h.db, h.hub, "set_member_voice", { userId: alice.id, voice: "  eve  " }, now, logger);
  assert.equal(
    h.db.get<{ tts_voice: string | null }>(`SELECT tts_voice FROM users WHERE id = ?`, alice.id)
      ?.tts_voice,
    "eve",
  );

  assert.deepEqual(capture.events, [
    "flair.updated",
    "flair.updated",
    "flair.suppressed",
    "flair.overwritten",
    "user.updated",
  ]);

  // Parameter validation.
  await rejectsWith(
    () => applyEffect(h.db, h.hub, "set_member_flair", { userId: alice.id, flair: "x".repeat(17) }, now),
    "invalid_flair",
  );
  await rejectsWith(
    () => applyEffect(h.db, h.hub, "set_member_flair", { userId: 99999, flair: "x" }, now),
    "user_not_found",
  );
  await rejectsWith(
    () => applyEffect(h.db, h.hub, "suppress_member_flair", { userId: alice.id, durationHours: 0 }, now),
    "invalid_duration",
  );
  await rejectsWith(
    () => applyEffect(h.db, h.hub, "suppress_member_flair", { userId: alice.id, durationHours: "8" }, now),
    "invalid_duration",
  );
  await rejectsWith(
    () => applyEffect(h.db, h.hub, "overwrite_member_flair", { userId: alice.id, flair: "" }, now),
    "invalid_flair",
  );
  await rejectsWith(
    () => applyEffect(h.db, h.hub, "set_member_voice", { userId: alice.id, voice: "" }, now),
    "invalid_voice",
  );
  await rejectsWith(
    () => applyEffect(h.db, h.hub, "set_member_voice", { userId: alice.id, voice: "v".repeat(33) }, now),
    "invalid_voice",
  );
  await rejectsWith(
    () => applyEffect(h.db, h.hub, "set_member_voice", { userId: 99999, voice: "eve" }, now),
    "user_not_found",
  );

  // Unknown kinds and malformed params.
  await rejectsWith(
    () => applyEffect(h.db, h.hub, "definitely_not_an_effect", {}, now),
    "unknown_effect",
  );
  await rejectsWith(
    () => applyEffect(h.db, h.hub, "set_member_flair", null, now),
    "invalid_params",
  );
  await rejectsWith(
    () => applyEffect(h.db, h.hub, "set_member_flair", { userId: admin.id }, now),
    "invalid_flair",
  );
});
