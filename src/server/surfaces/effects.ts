/**
 * Governance effects for the action catalogue (`FR-59`, `D-58`, `D-62`).
 *
 * `applyEffect` is the only server path that applies a catalogue change to a
 * channel surface or another user's flair/voice. Every kind validates its own
 * parameters and throws `AppError` with a stable code; malformed proposals are
 * refused before anything is written (`docs/06-governance.md` §4).
 */
import type { Db } from "../db.js";
import { AppError } from "../errors.js";
import { emitEvent, type EventLogger } from "../observability/events.js";
import type { Hub } from "../realtime/hub.js";
import { normalizeFlair, normalizeTopic } from "./service.js";

export const EFFECT_KINDS = [
  "set_channel_background",
  "clear_channel_background",
  "set_channel_topic",
  "set_member_flair",
  "suppress_member_flair",
  "overwrite_member_flair",
  "set_member_voice",
] as const;

export type EffectKind = (typeof EFFECT_KINDS)[number];

/** Flair overrides default to eight hours (`D-62`). */
export const DEFAULT_FLAIR_DURATION_HOURS = 8;
/** A media attachment is "recent" for action reuse for one day. */
export const RECENT_MEDIA_WINDOW_MS = 24 * 60 * 60 * 1000;

const MAX_DURATION_HOURS = 24 * 365;
const MAX_VOICE_LENGTH = 32;
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;

export interface ApplyEffectOptions {
  logger?: EventLogger;
  /** The action's proposer, when the caller knows it; also read from params. */
  proposerId?: number;
}

function optionsOf(
  input: ApplyEffectOptions | EventLogger | undefined,
): ApplyEffectOptions {
  if (input === undefined) return {};
  const candidate = input as EventLogger;
  if (
    typeof candidate.info === "function" ||
    typeof candidate.warn === "function" ||
    typeof candidate.error === "function"
  ) {
    return { logger: input as EventLogger };
  }
  return input as ApplyEffectOptions;
}

function asParams(params: unknown): Record<string, unknown> {
  if (typeof params !== "object" || params === null || Array.isArray(params)) {
    throw new AppError("invalid_params", "Effect params must be an object", 400);
  }
  return params as Record<string, unknown>;
}

function requireId(value: unknown, field: string, code: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
    throw new AppError(code, `${field} must be a positive integer`, 400);
  }
  return value;
}

function optionalId(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : null;
}

function requireChannelId(db: Db, params: Record<string, unknown>): number {
  const channelId = requireId(params.channelId, "channelId", "invalid_channel_id");
  const row = db.get<{ kind: string }>(`SELECT kind FROM conversations WHERE id = ?`, channelId);
  if (row === undefined) {
    throw new AppError("channel_not_found", "Channel not found", 404);
  }
  if (row.kind !== "channel") {
    throw new AppError("not_channel", "Effect requires a channel", 400);
  }
  return channelId;
}

function requireTargetUser(db: Db, params: Record<string, unknown>): number {
  const userId = requireId(params.userId, "userId", "invalid_user_id");
  const row = db.get<{ is_active: number }>(
    `SELECT is_active FROM users WHERE id = ?`,
    userId,
  );
  if (row === undefined || row.is_active !== 1) {
    throw new AppError("user_not_found", "User not found", 404);
  }
  return userId;
}

function requireFlair(raw: unknown, allowNull: boolean): string | null {
  if (raw === null && allowNull) return normalizeFlair(null);
  if (typeof raw !== "string") {
    throw new AppError("invalid_flair", "flair must be a string", 400);
  }
  const normalized = normalizeFlair(raw);
  if (!allowNull && normalized === null) {
    throw new AppError("invalid_flair", "Overwritten flair cannot be empty", 400);
  }
  return normalized;
}

function durationHoursOf(params: Record<string, unknown>): number {
  const raw = params.durationHours;
  if (raw === undefined) return DEFAULT_FLAIR_DURATION_HOURS;
  if (
    typeof raw !== "number" ||
    !Number.isFinite(raw) ||
    raw <= 0 ||
    raw > MAX_DURATION_HOURS
  ) {
    throw new AppError(
      "invalid_duration",
      "durationHours must be a positive number of hours",
      400,
    );
  }
  return raw;
}

function expiryFor(now: number, hours: number): number {
  return now + Math.round(hours * 3_600_000);
}

function proposerOf(
  params: Record<string, unknown>,
  options: ApplyEffectOptions,
): number | null {
  return (
    optionalId(options.proposerId) ??
    optionalId(params.proposerId) ??
    optionalId(params.proposedBy) ??
    optionalId(params.proposed_by) ??
    null
  );
}

/**
 * Applies one catalogue effect. Channel kinds require an existing channel;
 * background media must be an image attachment uploaded by the proposer or
 * created recently. The caller owns the transaction that marks the proposal.
 */
export function applyEffect(
  db: Db,
  hub: Hub,
  kind: string,
  params: unknown,
  now: number,
  optionsInput?: ApplyEffectOptions | EventLogger,
): void {
  void hub;
  if (typeof kind !== "string" || kind === "") {
    throw new AppError("unknown_effect", "Effect kind is required", 400);
  }
  const options = optionsOf(optionsInput);
  const logger = options.logger;
  const values = asParams(params);

  switch (kind) {
    case "set_channel_background": {
      const channelId = requireChannelId(db, values);
      const mediaId = requireId(values.mediaId, "mediaId", "invalid_media_id");
      const media = db.get<{
        kind: string;
        storage_key: string;
        uploaded_by: number;
        created_at: number;
      }>(
        `SELECT kind, storage_key, uploaded_by, created_at FROM attachments WHERE id = ?`,
        mediaId,
      );
      if (media === undefined) {
        throw new AppError("invalid_media", "Media not found", 400);
      }
      if (media.kind !== "image") {
        throw new AppError("invalid_media", "Background media must be an image", 400);
      }
      const proposerId = proposerOf(values, options);
      const recent = media.created_at >= now - RECENT_MEDIA_WINDOW_MS;
      const owned = proposerId !== null && media.uploaded_by === proposerId;
      if (!recent && !owned) {
        throw new AppError(
          "invalid_media",
          "Background media must belong to the proposer or be recent",
          400,
        );
      }
      db.run(
        `UPDATE conversations SET background_key = ? WHERE id = ?`,
        media.storage_key,
        channelId,
      );
      emitEvent(logger, "channel.background_set", {
        conversationId: channelId,
        mediaId,
      });
      return;
    }

    case "clear_channel_background": {
      const channelId = requireChannelId(db, values);
      db.run(`UPDATE conversations SET background_key = NULL WHERE id = ?`, channelId);
      emitEvent(logger, "channel.background_cleared", { conversationId: channelId });
      return;
    }

    case "set_channel_topic": {
      const channelId = requireChannelId(db, values);
      const raw = values.topic;
      if (raw !== null && typeof raw !== "string") {
        throw new AppError("invalid_topic", "topic must be a string or null", 400);
      }
      const topic = normalizeTopic(raw);
      db.run(`UPDATE conversations SET topic = ? WHERE id = ?`, topic, channelId);
      emitEvent(logger, "channel.topic_set", { conversationId: channelId, topic });
      return;
    }

    case "set_member_flair": {
      const userId = requireTargetUser(db, values);
      const flair = requireFlair(values.flair, true);
      db.run(`UPDATE users SET flair = ? WHERE id = ?`, flair, userId);
      emitEvent(logger, "flair.updated", { userId, flair });
      return;
    }

    case "suppress_member_flair": {
      const userId = requireTargetUser(db, values);
      const hours = durationHoursOf(values);
      const expiresAt = expiryFor(now, hours);
      const byProposal =
        optionalId(values.proposalId) ??
        optionalId(values.byProposal) ??
        optionalId(values.by_proposal);
      db.run(
        `INSERT INTO flair_overrides (user_id, kind, flair, expires_at, by_proposal, created_at)
         VALUES (?, 'suppress', NULL, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           kind = 'suppress',
           flair = NULL,
           expires_at = excluded.expires_at,
           by_proposal = excluded.by_proposal,
           created_at = excluded.created_at`,
        userId,
        expiresAt,
        byProposal,
        now,
      );
      emitEvent(logger, "flair.suppressed", { userId, expiresAt, durationHours: hours });
      return;
    }

    case "overwrite_member_flair": {
      const userId = requireTargetUser(db, values);
      const flair = requireFlair(values.flair, false);
      const hours = durationHoursOf(values);
      const expiresAt = expiryFor(now, hours);
      const byProposal =
        optionalId(values.proposalId) ??
        optionalId(values.byProposal) ??
        optionalId(values.by_proposal);
      db.run(
        `INSERT INTO flair_overrides (user_id, kind, flair, expires_at, by_proposal, created_at)
         VALUES (?, 'overwrite', ?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           kind = 'overwrite',
           flair = excluded.flair,
           expires_at = excluded.expires_at,
           by_proposal = excluded.by_proposal,
           created_at = excluded.created_at`,
        userId,
        flair,
        expiresAt,
        byProposal,
        now,
      );
      emitEvent(logger, "flair.overwritten", {
        userId,
        flair,
        expiresAt,
        durationHours: hours,
      });
      return;
    }

    case "set_member_voice": {
      const userId = requireTargetUser(db, values);
      const raw = values.voice;
      if (typeof raw !== "string") {
        throw new AppError("invalid_voice", "voice must be a string", 400);
      }
      const voice = raw.trim();
      if (
        voice === "" ||
        Array.from(voice).length > MAX_VOICE_LENGTH ||
        CONTROL_CHARACTERS.test(voice)
      ) {
        throw new AppError(
          "invalid_voice",
          `voice must be 1–${MAX_VOICE_LENGTH} characters on one line`,
          400,
        );
      }
      db.run(`UPDATE users SET tts_voice = ? WHERE id = ?`, voice, userId);
      emitEvent(logger, "user.updated", { userId, fields: "ttsVoice", by: "action" });
      return;
    }

    default:
      throw new AppError("unknown_effect", `Unknown effect kind: ${kind}`, 400);
  }
}

/**
 * Deletes expired `flair_overrides` rows and emits `flair.restored`. The
 * plugin runs this every 30 seconds and on its own interval; tests call it
 * directly with a fixed clock.
 */
export function sweepExpiredFlairOverrides(
  db: Db,
  hub: Hub,
  now: number,
  optionsInput?: ApplyEffectOptions | EventLogger,
): number {
  void hub;
  const options = optionsOf(optionsInput);
  const expired = db.all<{ user_id: number; kind: string }>(
    `SELECT user_id, kind FROM flair_overrides WHERE expires_at <= ?`,
    now,
  );
  if (expired.length === 0) return 0;
  db.transaction(() => {
    db.run(`DELETE FROM flair_overrides WHERE expires_at <= ?`, now);
  });
  for (const row of expired) {
    emitEvent(options.logger, "flair.restored", { userId: row.user_id, kind: row.kind });
  }
  return expired.length;
}

export const sweepFlairOverrides = sweepExpiredFlairOverrides;
export const sweepExpiredFlair = sweepExpiredFlairOverrides;
