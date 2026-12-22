/**
 * Channel surfaces (topic, background), pins and flair (`FR-55`…`FR-58`,
 * `D-59`, `D-61`, `D-62`).
 *
 * Authorization mirrors the rest of the server:
 * - private conversations answer 404 to non-members (`D-30`);
 * - channels are readable by every active user (`D-03`); topic and background
 *   writes belong to the channel owner or a site admin;
 * - pinning and unpinning charge the caller through the ledger in the same
 *   transaction as the pin row (`NFR-17`).
 */
import type {
  ConversationKind,
  FlairView,
  MembershipRole,
  PinnedMessageView,
} from "../../shared/types.js";
import { READABLE_CONVERSATION_PREDICATE } from "../conversations/service.js";
import type { Db } from "../db.js";
import { AppError } from "../errors.js";
import { emitEvent, type EventLogger } from "../observability/events.js";
import { governanceSetting, spend } from "../tokens/ledger.js";

export const MAX_TOPIC_LENGTH = 140;
export const MAX_FLAIR_LENGTH = 16;
export const MAX_PINS = 5;

const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;

export interface SurfaceView {
  topic: string | null;
  backgroundUrl: string | null;
}

export interface BackgroundUpdate {
  previousKey: string | null;
  surface: SurfaceView;
}

interface SurfaceContextRow {
  id: number;
  kind: ConversationKind;
  is_archived: number;
  topic: string | null;
  background_key: string | null;
  actor_is_admin: number;
  member_role: MembershipRole | null;
}

interface MessageRow {
  id: number;
  conversation_id: number;
  body: string;
  deleted_at: number | null;
}

interface PinRow {
  message_id: number;
  pinned_by: number;
  created_at: number;
  body: string;
}

interface FlairOverrideRow {
  kind: "suppress" | "overwrite";
  flair: string | null;
  expires_at: number;
}

/** Trims a topic; blank clears it; enforces 140 code points and one line. */
export function normalizeTopic(raw: string | null): string | null {
  if (raw === null) return null;
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  if (Array.from(trimmed).length > MAX_TOPIC_LENGTH) {
    throw new AppError(
      "invalid_topic",
      `Topic must be at most ${MAX_TOPIC_LENGTH} characters`,
      400,
    );
  }
  if (CONTROL_CHARACTERS.test(trimmed)) {
    throw new AppError("invalid_topic", "Topic must be a single line", 400);
  }
  return trimmed;
}

/** Trims a flair; blank clears it; enforces 16 code points (emoji count as one). */
export function normalizeFlair(raw: string | null): string | null {
  if (raw === null) return null;
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  if (Array.from(trimmed).length > MAX_FLAIR_LENGTH) {
    throw new AppError(
      "invalid_flair",
      `Flair must be at most ${MAX_FLAIR_LENGTH} characters`,
      400,
    );
  }
  if (CONTROL_CHARACTERS.test(trimmed)) {
    throw new AppError("invalid_flair", "Flair must be a single line", 400);
  }
  return trimmed;
}

function readContext(
  db: Db,
  conversationId: number,
  userId: number,
): SurfaceContextRow | undefined {
  return db.get<SurfaceContextRow>(
    `SELECT c.id, c.kind, c.is_archived, c.topic, c.background_key,
            u.is_admin AS actor_is_admin,
            m.role AS member_role
       FROM conversations c
       JOIN users u ON u.id = ? AND u.is_active = 1
       LEFT JOIN conversation_members m
              ON m.conversation_id = c.id AND m.user_id = u.id
      WHERE c.id = ? AND ${READABLE_CONVERSATION_PREDICATE}`,
    userId,
    conversationId,
    userId,
  );
}

function requireReadable(db: Db, conversationId: number, userId: number): SurfaceContextRow {
  const row = readContext(db, conversationId, userId);
  if (row === undefined) throw new AppError("not_found", "Not found", 404);
  return row;
}

function assertChannelWriter(context: SurfaceContextRow): void {
  if (context.kind !== "channel") {
    throw new AppError("not_channel", "Only channels have a topic and background", 400);
  }
  if (context.actor_is_admin !== 1 && context.member_role !== "owner") {
    throw new AppError(
      "forbidden",
      "Only the channel owner or an admin can change the channel surface",
      403,
    );
  }
}

function surfaceFromContext(conversationId: number, context: SurfaceContextRow): SurfaceView {
  return {
    topic: context.topic,
    backgroundUrl:
      context.background_key === null ? null : `/api/conversations/${conversationId}/background`,
  };
}

/** `GET /api/conversations/:id/surface` for any readable conversation. */
export function getSurface(db: Db, viewerId: number, conversationId: number): SurfaceView {
  const context = requireReadable(db, conversationId, viewerId);
  return surfaceFromContext(conversationId, context);
}

/** Pre-flight check used before reading a background upload's bytes. */
export function assertSurfaceWriter(db: Db, actorId: number, conversationId: number): void {
  assertChannelWriter(requireReadable(db, conversationId, actorId));
}

/** `PATCH /api/conversations/:id/topic`; channel owner or site admin only. */
export function setTopic(
  db: Db,
  actorId: number,
  conversationId: number,
  rawTopic: string | null,
  logger?: EventLogger,
): SurfaceView {
  const context = requireReadable(db, conversationId, actorId);
  assertChannelWriter(context);
  const topic = normalizeTopic(rawTopic);
  db.run(`UPDATE conversations SET topic = ? WHERE id = ?`, topic, conversationId);
  emitEvent(logger, "channel.topic_set", { conversationId, actorId, topic });
  return getSurface(db, actorId, conversationId);
}

function cleanStorageKey(key: string): string {
  if (key.length < 1 || key.length > 300 || key.includes("..") || CONTROL_CHARACTERS.test(key)) {
    throw new AppError("validation", "Invalid background key", 400);
  }
  return key;
}

/** Persists a stored background key and reports the key it replaced. */
export function setBackground(
  db: Db,
  actorId: number,
  conversationId: number,
  storageKey: string,
  logger?: EventLogger,
): BackgroundUpdate {
  const context = requireReadable(db, conversationId, actorId);
  assertChannelWriter(context);
  const key = cleanStorageKey(storageKey);
  db.run(`UPDATE conversations SET background_key = ? WHERE id = ?`, key, conversationId);
  emitEvent(logger, "channel.background_set", { conversationId, actorId });
  return {
    previousKey: context.background_key,
    surface: getSurface(db, actorId, conversationId),
  };
}

/** Removes the background; an already-empty background is a no-op success. */
export function clearBackground(
  db: Db,
  actorId: number,
  conversationId: number,
  logger?: EventLogger,
): BackgroundUpdate {
  const context = requireReadable(db, conversationId, actorId);
  assertChannelWriter(context);
  const previousKey = context.background_key;
  if (previousKey !== null) {
    db.run(`UPDATE conversations SET background_key = NULL WHERE id = ?`, conversationId);
    emitEvent(logger, "channel.background_cleared", { conversationId, actorId });
  }
  return {
    previousKey,
    surface:
      previousKey === null
        ? surfaceFromContext(conversationId, context)
        : getSurface(db, actorId, conversationId),
  };
}

/** The stored key for a reader; null when unset. Throws 404 for non-members. */
export function getBackgroundKey(
  db: Db,
  viewerId: number,
  conversationId: number,
): string | null {
  return requireReadable(db, conversationId, viewerId).background_key;
}

function readMessageRow(db: Db, messageId: number): MessageRow | undefined {
  return db.get<MessageRow>(
    `SELECT id, conversation_id, body, deleted_at FROM messages WHERE id = ?`,
    messageId,
  );
}

/**
 * Product deletion is a soft delete (`D-10`), so the FK cascade on `pins` does
 * not fire. Clean the stale pin rows whenever pins are touched; the trigger
 * installed by the plugin does the same at delete time.
 */
function pruneDeletedPins(db: Db, conversationId: number): void {
  db.run(
    `DELETE FROM pins
      WHERE conversation_id = ?
        AND message_id IN (
              SELECT id FROM messages
               WHERE conversation_id = ? AND deleted_at IS NOT NULL
            )`,
    conversationId,
    conversationId,
  );
}

function previewForMessage(body: string, attachmentKinds: string[] | undefined): string {
  const trimmed = body.trim();
  if (trimmed !== "") return trimmed;
  if (attachmentKinds === undefined || attachmentKinds.length === 0) return "";
  return attachmentKinds
    .map((kind) => (kind === "voice" ? "🎤 Voice message" : kind === "gif" ? "GIF" : "📷 Photo"))
    .join(" · ");
}

function readPins(db: Db, conversationId: number): PinnedMessageView[] {
  const rows = db.all<PinRow>(
    `SELECT p.message_id, p.pinned_by, p.created_at, m.body
       FROM pins p
       JOIN messages m ON m.id = p.message_id
      WHERE p.conversation_id = ? AND m.deleted_at IS NULL
      ORDER BY p.created_at DESC, p.message_id DESC`,
    conversationId,
  );

  const kindsByMessage = new Map<number, string[]>();
  const emptyBodies = rows.filter((row) => row.body.trim() === "").map((row) => row.message_id);
  if (emptyBodies.length > 0) {
    const attachmentRows = db.all<{ message_id: number; kind: string }>(
      `SELECT message_id, kind FROM attachments
        WHERE message_id IN (${Array.from({ length: emptyBodies.length }, () => "?").join(",")})
        ORDER BY id`,
      ...emptyBodies,
    );
    for (const row of attachmentRows) {
      const kinds = kindsByMessage.get(row.message_id) ?? [];
      kinds.push(row.kind);
      kindsByMessage.set(row.message_id, kinds);
    }
  }

  return rows.map((row) => ({
    messageId: row.message_id,
    pinnedBy: row.pinned_by,
    createdAt: row.created_at,
    preview: previewForMessage(row.body, kindsByMessage.get(row.message_id)),
  }));
}

/** `GET /api/conversations/:id/pins` for a member (channels: any active user). */
export function listPins(db: Db, viewerId: number, conversationId: number): PinnedMessageView[] {
  requireReadable(db, conversationId, viewerId);
  pruneDeletedPins(db, conversationId);
  return readPins(db, conversationId);
}

export interface PinOptions {
  replaceMessageId?: number;
  logger?: EventLogger;
}

/**
 * `POST /api/messages/:id/pin`. A repeat pin is idempotent (no second charge);
 * a swap deletes the old pin and inserts the new one under one `pin_swap`
 * charge in one transaction (`NFR-17`).
 */
export function pinMessage(
  db: Db,
  actorId: number,
  messageId: number,
  now: number,
  options: PinOptions = {},
): PinnedMessageView[] {
  const replaceMessageId = options.replaceMessageId;
  if (
    replaceMessageId !== undefined &&
    (!Number.isInteger(replaceMessageId) || replaceMessageId <= 0)
  ) {
    throw new AppError("invalid_params", "replaceMessageId must be a positive integer", 400);
  }

  const message = readMessageRow(db, messageId);
  if (message === undefined || message.deleted_at !== null) {
    throw new AppError("not_found", "Not found", 404);
  }
  const context = requireReadable(db, message.conversation_id, actorId);
  if (context.is_archived === 1 && context.actor_is_admin !== 1) {
    throw new AppError("archived", "Channel is archived and read-only", 403);
  }
  const conversationId = message.conversation_id;

  const outcome = db.transaction(() => {
    pruneDeletedPins(db, conversationId);
    const already = db.get<{ ok: number }>(
      `SELECT 1 AS ok FROM pins WHERE conversation_id = ? AND message_id = ?`,
      conversationId,
      messageId,
    );
    if (already !== undefined) {
      return { charged: false, swapped: false, cost: 0 };
    }

    let oldMessageId: number | null = null;
    if (replaceMessageId !== undefined) {
      if (replaceMessageId === messageId) {
        throw new AppError(
          "invalid_params",
          "replaceMessageId must name another pinned message",
          400,
        );
      }
      const replaced = db.get<{ ok: number }>(
        `SELECT 1 AS ok
           FROM pins p
           JOIN messages m ON m.id = p.message_id
          WHERE p.conversation_id = ? AND p.message_id = ? AND m.deleted_at IS NULL`,
        conversationId,
        replaceMessageId,
      );
      if (replaced === undefined) {
        throw new AppError("not_pinned", "The message to replace is not pinned", 404);
      }
      oldMessageId = replaceMessageId;
    } else {
      const count =
        db.get<{ count: number }>(
          `SELECT COUNT(*) AS count
             FROM pins p
             JOIN messages m ON m.id = p.message_id
            WHERE p.conversation_id = ? AND m.deleted_at IS NULL`,
          conversationId,
        )?.count ?? 0;
      if (count >= MAX_PINS) {
        throw new AppError(
          "pin_limit",
          `A conversation can have at most ${MAX_PINS} pins`,
          409,
        );
      }
    }

    const swapped = oldMessageId !== null;
    const cost = governanceSetting(db, swapped ? "pin_swap_cost" : "pin_cost");
    if (oldMessageId !== null) {
      db.run(
        `DELETE FROM pins WHERE conversation_id = ? AND message_id = ?`,
        conversationId,
        oldMessageId,
      );
      db.run(
        `INSERT INTO pins (conversation_id, message_id, pinned_by, created_at)
         VALUES (?, ?, ?, ?)`,
        conversationId,
        messageId,
        actorId,
        now,
      );
      spend(db, {
        userId: actorId,
        reason: "pin_swap",
        cost,
        refType: "message",
        refId: messageId,
        now,
      });
    } else {
      db.run(
        `INSERT INTO pins (conversation_id, message_id, pinned_by, created_at)
         VALUES (?, ?, ?, ?)`,
        conversationId,
        messageId,
        actorId,
        now,
      );
      spend(db, {
        userId: actorId,
        reason: "pin",
        cost,
        refType: "message",
        refId: messageId,
        now,
      });
    }
    return { charged: true, swapped, cost };
  });

  if (outcome.charged) {
    if (outcome.swapped) {
      emitEvent(options.logger, "pin.swapped", {
        conversationId,
        messageId,
        replacedMessageId: replaceMessageId,
        actorId,
        cost: outcome.cost,
      });
    } else {
      emitEvent(options.logger, "pin.added", {
        conversationId,
        messageId,
        actorId,
        cost: outcome.cost,
      });
    }
    emitEvent(options.logger, "token.spend", {
      userId: actorId,
      reason: outcome.swapped ? "pin_swap" : "pin",
      amount: outcome.cost,
      refType: "message",
      refId: messageId,
    });
  }

  return readPins(db, conversationId);
}

/** `DELETE /api/messages/:id/pin`; charges `unpin_cost` in one transaction. */
export function unpinMessage(
  db: Db,
  actorId: number,
  messageId: number,
  now: number,
  logger?: EventLogger,
): void {
  const message = readMessageRow(db, messageId);
  if (message === undefined || message.deleted_at !== null) {
    throw new AppError("not_pinned", "Message is not pinned", 404);
  }
  const context = requireReadable(db, message.conversation_id, actorId);
  if (context.is_archived === 1 && context.actor_is_admin !== 1) {
    throw new AppError("archived", "Channel is archived and read-only", 403);
  }
  const conversationId = message.conversation_id;

  const cost = db.transaction(() => {
    const pin = db.get<{ ok: number }>(
      `SELECT 1 AS ok FROM pins WHERE conversation_id = ? AND message_id = ?`,
      conversationId,
      messageId,
    );
    if (pin === undefined) {
      throw new AppError("not_pinned", "Message is not pinned", 404);
    }
    const unpinCost = governanceSetting(db, "unpin_cost");
    spend(db, {
      userId: actorId,
      reason: "unpin",
      cost: unpinCost,
      refType: "message",
      refId: messageId,
      now,
    });
    db.run(
      `DELETE FROM pins WHERE conversation_id = ? AND message_id = ?`,
      conversationId,
      messageId,
    );
    return unpinCost;
  });

  emitEvent(logger, "pin.removed", { conversationId, messageId, actorId, cost });
  emitEvent(logger, "token.spend", {
    userId: actorId,
    reason: "unpin",
    amount: cost,
    refType: "message",
    refId: messageId,
  });
}

/** Resolves the user's stored flair plus any active suppress/overwrite override. */
export function readFlairView(db: Db, userId: number, now: number): FlairView {
  const user = db.get<{ flair: string | null; is_active: number }>(
    `SELECT flair, is_active FROM users WHERE id = ?`,
    userId,
  );
  if (user === undefined || user.is_active !== 1) {
    throw new AppError("not_found", "No such user.", 404);
  }
  const override = db.get<FlairOverrideRow>(
    `SELECT kind, flair, expires_at
       FROM flair_overrides
      WHERE user_id = ? AND expires_at > ?`,
    userId,
    now,
  );
  if (override !== undefined) {
    if (override.kind === "suppress") {
      return {
        flair: user.flair,
        suppressedUntil: override.expires_at,
        override: null,
        effective: null,
      };
    }
    return {
      flair: user.flair,
      suppressedUntil: null,
      override: override.flair,
      effective: override.flair,
    };
  }
  return {
    flair: user.flair,
    suppressedUntil: null,
    override: null,
    effective: user.flair,
  };
}

/** `PATCH /api/me/flair`; trims and caps at 16 code points, empty clears. */
export function setOwnFlair(
  db: Db,
  userId: number,
  rawFlair: string | null,
  now: number,
  logger?: EventLogger,
): FlairView {
  const flair = normalizeFlair(rawFlair);
  const result = db.run(
    `UPDATE users SET flair = ? WHERE id = ? AND is_active = 1`,
    flair,
    userId,
  );
  if (result.changes !== 1) throw new AppError("not_found", "No such user.", 404);
  emitEvent(logger, "flair.updated", { userId, flair });
  return readFlairView(db, userId, now);
}

/** `GET /api/users/:id/flair`. */
export function getUserFlair(db: Db, userId: number, now: number): FlairView {
  return readFlairView(db, userId, now);
}

/**
 * Soft deletion keeps the message row (`D-10`), so the FK cascade cannot clear
 * its pin. Install an idempotent trigger once when the plugin starts.
 */
export function ensurePinDeleteTrigger(db: Db): void {
  db.run(
    `CREATE TRIGGER IF NOT EXISTS pins_message_soft_delete
       AFTER UPDATE OF deleted_at ON messages
       WHEN NEW.deleted_at IS NOT NULL
       BEGIN
         DELETE FROM pins WHERE message_id = NEW.id;
       END`,
  );
}
