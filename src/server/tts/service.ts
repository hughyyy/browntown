/**
 * Read-aloud policy (`FR-46`, `FR-47`, `D-40`) and the account's media preferences.
 *
 * Three rules live here, so neither the route nor the provider can skip one:
 *
 * 1. **The gate.** `tts_xai` is a per-user feature (`D-40`); an admin may enable
 *    themselves, which is how the owner tries the paid voice first. Nothing else
 *    opens it. A closed gate is a 403 on synthesis, never a silent downgrade.
 * 2. **The conversation.** A message is readable only through the conversation
 *    service's own membership check (`D-30`), so a message id from another
 *    conversation answers 404 exactly like a missing one. Deleted messages are
 *    hidden from every product surface (`D-10`), so they answer 404 too.
 * 3. **The text.** Only a message's own text is spoken, capped in characters;
 *    attachments are refused by the route because there is no text to speak.
 *
 * Preferences are account-level (not per device): `tts_voice` holds a voice id
 * the provider catalog offered, `autoplay_voice` the voice-note autoplay toggle
 * (`D-39`).
 */
import type { UserId } from "../../shared/types.js";
import { appendAudit } from "../admin/audit.js";
import type { ConversationService } from "../conversations/service.js";
import type { Db, SqlValue } from "../db.js";
import { AppError } from "../errors.js";
import { emitEvent, type EventLogger } from "../observability/events.js";
import {
  TTS_TEXT_CAP,
  isTtsVoice,
  type TtsProvider,
  type TtsVoice,
} from "./provider.js";

/**
 * The entitlement catalog. A feature is one row per (user, feature); adding a
 * member here is what the admin route accepts and what `/api/tts/voices` reads.
 */
const ENTITLEMENTS = ["tts_xai"] as const;

export type Entitlement = (typeof ENTITLEMENTS)[number];

export const ENTITLEMENT_LIST: readonly Entitlement[] = ENTITLEMENTS;

export function isEntitlement(value: string): value is Entitlement {
  return (ENTITLEMENTS as readonly string[]).includes(value);
}

/** The gate that opens the xAI voice; `local` needs none (`D-40`). */
const XAI_FEATURE: Entitlement = "tts_xai";

export interface MediaPreferences {
  /** A catalog voice id, or null for the provider's default. */
  ttsVoice: string | null;
  autoplayVoice: boolean;
}

/** Absent means "leave it alone"; `ttsVoice: null` clears the choice. */
export interface MediaPreferencesPatch {
  ttsVoice?: string | null;
  autoplayVoice?: boolean;
}

/** `GET /api/tts/voices` (`FR-47`): what this account may play. */
export interface TtsVoiceList {
  provider: string;
  /** The per-user gate, not availability: `local` needs none and is always true. */
  entitled: boolean;
  /** Empty unless the server voice is both configured and open to this account. */
  voices: TtsVoice[];
  /** The voice this account would use now; null when the list is empty. */
  defaultVoice: string | null;
}

export interface TtsAudio {
  audio: Buffer;
  /** The voice id actually used, after the request and the account's choice. */
  voice: string;
}

export interface UserFeature {
  feature: Entitlement;
  enabled: boolean;
  enabledAt: number | null;
}

/** The caller as the gates see them: id plus the admin exemption (`D-40`). */
export interface TtsActor {
  id: UserId;
  isAdmin: boolean;
}

interface SettingsRow {
  tts_voice: string | null;
  autoplay_voice: number;
}

interface MessageRow {
  id: number;
  conversation_id: number;
  body: string;
  deleted_at: number | null;
}

interface FeatureRow {
  feature: string;
  enabled_at: number;
}

export interface TtsService {
  voices(actor: TtsActor): TtsVoiceList;
  /** MP3 for one message; throws before any provider call when a rule refuses. */
  synthesize(actor: TtsActor, input: { messageId: number; voice?: string | null }): Promise<TtsAudio>;
  readMediaPreferences(userId: UserId): MediaPreferences;
  writeMediaPreferences(userId: UserId, patch: MediaPreferencesPatch): MediaPreferences;
  listFeatures(userId: UserId): UserFeature[];
  /**
   * Admin enable/disable. The audit row is written in the same transaction, and
   * only when the state actually changed (a repeated enable is a no-op).
   */
  setFeature(input: {
    actorId: UserId;
    actorIp: string | null;
    userId: UserId;
    feature: string;
    enabled: boolean;
  }): UserFeature[];
}

export interface TtsServiceOptions {
  db: Db;
  conversations: ConversationService;
  provider: TtsProvider;
  now?: () => number;
  /** Structured events (`observability/events.ts`); absent means silent. */
  logger?: EventLogger;
}

export function createTtsService(options: TtsServiceOptions): TtsService {
  const { db, conversations, provider } = options;
  const now = options.now ?? Date.now;
  const logger = options.logger;

  function readPreferences(userId: UserId): MediaPreferences {
    const row = db.get<SettingsRow>(
      `SELECT tts_voice, autoplay_voice FROM users WHERE id = ?`,
      userId,
    );
    if (row === undefined) throw new AppError("not_found", "No such user.", 404);
    return { ttsVoice: row.tts_voice, autoplayVoice: row.autoplay_voice === 1 };
  }

  function hasFeature(userId: UserId, feature: Entitlement): boolean {
    return (
      db.get<{ ok: number }>(
        `SELECT 1 AS ok FROM user_features WHERE user_id = ? AND feature = ?`,
        userId,
        feature,
      ) !== undefined
    );
  }

  /** `D-40`: the gate is open for an enabled account, or for an admin on itself. */
  function entitled(actor: TtsActor): boolean {
    return actor.isAdmin || hasFeature(actor.id, XAI_FEATURE);
  }

  function featuresOf(userId: UserId): UserFeature[] {
    const rows = db.all<FeatureRow>(
      `SELECT feature, enabled_at FROM user_features WHERE user_id = ?`,
      userId,
    );
    const enabled = new Map(rows.map((row) => [row.feature, row.enabled_at]));
    return ENTITLEMENT_LIST.map((feature) => {
      const enabledAt = enabled.get(feature);
      return { feature, enabled: enabledAt !== undefined, enabledAt: enabledAt ?? null };
    });
  }

  /** The account's stored voice, ignored when the catalog no longer offers it. */
  function storedVoice(userId: UserId): string | null {
    const stored = readPreferences(userId).ttsVoice;
    return stored !== null && isTtsVoice(stored) ? stored : null;
  }

  return {
    voices(actor: TtsActor): TtsVoiceList {
      const resolution = provider.resolve(storedVoice(actor.id));
      const open = entitled(actor);
      const usable = resolution.provider === "xai" && open;
      return {
        provider: resolution.provider,
        entitled: resolution.provider === "xai" ? open : true,
        voices: usable ? [...provider.voices()] : [],
        defaultVoice: usable ? resolution.voice : null,
      };
    },

    async synthesize(
      actor: TtsActor,
      input: { messageId: number; voice?: string | null },
    ): Promise<TtsAudio> {
      const resolution = provider.resolve(storedVoice(actor.id));
      if (resolution.provider === "xai" && !entitled(actor)) {
        throw new AppError(
          "tts_not_entitled",
          "This account does not have the server voice enabled.",
          403,
        );
      }

      const requested = input.voice ?? null;
      if (requested !== null && !isTtsVoice(requested)) {
        throw new AppError("invalid_voice", "Unknown voice.", 400);
      }
      const voice = requested ?? resolution.voice;
      if (voice === null) {
        // `local`: no server adapter, and provider.ts refuses the same way.
        throw new AppError(
          "tts_unavailable",
          "No server voice is configured; this account uses the browser engine.",
          503,
        );
      }
      if (!provider.isConfigured()) {
        throw new AppError("tts_unavailable", "The xAI voice is not configured.", 503);
      }

      const message = db.get<MessageRow>(
        `SELECT id, conversation_id, body, deleted_at FROM messages WHERE id = ?`,
        input.messageId,
      );
      if (message === undefined || message.deleted_at !== null) {
        throw new AppError("not_found", "Not found", 404);
      }
      conversations.assertMember(message.conversation_id, actor.id);

      const text = message.body.trim();
      if (text === "") {
        throw new AppError("no_text", "This message has no text to read.", 400);
      }
      if (Array.from(text).length > TTS_TEXT_CAP) {
        throw new AppError(
          "text_too_long",
          `Read aloud covers up to ${TTS_TEXT_CAP} characters.`,
          400,
        );
      }

      const audio = await (async (): Promise<Buffer> => {
        emitEvent(logger, "tts.request", {
          userId: actor.id,
          chars: Array.from(text).length,
          provider: resolution.provider,
          voice,
        });
        try {
          return await provider.synthesize({ text, voice });
        } catch (error) {
          emitEvent(
            logger,
            "tts.failed",
            {
              userId: actor.id,
              provider: resolution.provider,
              code: error instanceof AppError ? error.code : "provider_failure",
            },
            "warn",
          );
          throw error;
        }
      })();
      return { audio, voice };
    },

    readMediaPreferences(userId: UserId): MediaPreferences {
      return readPreferences(userId);
    },

    writeMediaPreferences(userId: UserId, patch: MediaPreferencesPatch): MediaPreferences {
      const assignments: string[] = [];
      const params: SqlValue[] = [];

      if (patch.ttsVoice !== undefined) {
        if (patch.ttsVoice !== null && !isTtsVoice(patch.ttsVoice)) {
          throw new AppError("invalid_voice", "Unknown voice.", 400);
        }
        assignments.push("tts_voice = ?");
        params.push(patch.ttsVoice);
      }
      if (patch.autoplayVoice !== undefined) {
        assignments.push("autoplay_voice = ?");
        params.push(patch.autoplayVoice ? 1 : 0);
      }
      if (assignments.length === 0) return readPreferences(userId);

      const result = db.run(
        `UPDATE users SET ${assignments.join(", ")} WHERE id = ?`,
        ...params,
        userId,
      );
      if (result.changes !== 1) throw new AppError("not_found", "No such user.", 404);
      return readPreferences(userId);
    },

    listFeatures(userId: UserId): UserFeature[] {
      const row = db.get<{ id: number }>(`SELECT id FROM users WHERE id = ?`, userId);
      if (row === undefined) throw new AppError("not_found", "No such user.", 404);
      return featuresOf(userId);
    },

    setFeature(input: {
      actorId: UserId;
      actorIp: string | null;
      userId: UserId;
      feature: string;
      enabled: boolean;
    }): UserFeature[] {
      if (!isEntitlement(input.feature)) {
        throw new AppError("invalid_feature", "Unknown feature.", 400);
      }
      const target = db.get<{ handle: string }>(
        `SELECT handle FROM users WHERE id = ?`,
        input.userId,
      );
      if (target === undefined) throw new AppError("not_found", "No such user.", 404);

      const at = now();
      const already = hasFeature(input.userId, input.feature);
      if (already !== input.enabled) {
        db.transaction(() => {
          if (input.enabled) {
            db.run(
              `INSERT INTO user_features (user_id, feature, enabled_at) VALUES (?, ?, ?)`,
              input.userId,
              input.feature,
              at,
            );
          } else {
            db.run(
              `DELETE FROM user_features WHERE user_id = ? AND feature = ?`,
              input.userId,
              input.feature,
            );
          }
          appendAudit(db, {
            actorId: input.actorId,
            action: input.enabled ? "user.feature_enable" : "user.feature_disable",
            target: `@${target.handle}`,
            detail: JSON.stringify({ feature: input.feature }),
            ip: input.actorIp,
            now: at,
          });
        });
      }
      return featuresOf(input.userId);
    },
  };
}
