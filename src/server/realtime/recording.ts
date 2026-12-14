/**
 * Recording activity (`FR-48`, `D-45`): `{t:'recording', conversationId, active}`
 * in, `{t:'activity', …, kind:'recording', active, until}` out.
 *
 * Rules:
 * - DMs and groups only. Channels keep `FR-26`'s no-indicator rule, so a channel
 *   frame is dropped — membership alone would accept it, because every user is
 *   a member of every channel.
 * - The notes-to-self conversation (`FR-44`, `D-36`) has no other member and
 *   must show no indicator; a conversation whose only member is the sender is
 *   dropped.
 * - A start is throttled to one broadcast per user per conversation per three
 *   seconds and carries `until = now + 6000`, so a client that repeats the frame
 *   while recording keeps the badge alive without a broadcast per frame. A stop
 *   is never throttled — it clears the badge immediately and resets the window,
 *   so the next recording announces itself at once.
 */
import type { Access } from "../access.js";
import type { Db } from "../db.js";
import type { Hub } from "./hub.js";

/** One broadcast per user per conversation per window. */
const RECORDING_WINDOW_MS = 3_000;

/** How long an active badge survives without a refresh (`FR-48`). */
const RECORDING_TTL_MS = 6_000;

/** Stop remembering throttles once the map is far larger than a real group. */
const THROTTLE_ENTRIES_BOUND = 10_000;

export interface RecordingOptions {
  db: Db;
  access: Access;
  hub: Hub;
  now?: () => number;
  windowMs?: number;
  ttlMs?: number;
}

export interface RecordingService {
  /** Handles one valid `recording` frame; drops it when the rules forbid it. */
  handle(userId: number, conversationId: number, active: boolean): void;
}

export function createRecording(options: RecordingOptions): RecordingService {
  const { db, access, hub, now = Date.now } = options;
  const windowMs = options.windowMs ?? RECORDING_WINDOW_MS;
  const ttlMs = options.ttlMs ?? RECORDING_TTL_MS;
  /** key `conversationId:userId` → last start broadcast time. */
  const lastBroadcastAt = new Map<string, number>();

  return {
    handle(userId: number, conversationId: number, active: boolean): void {
      const conversation = db.get<{ kind: string }>(
        "SELECT kind FROM conversations WHERE id = ? AND is_archived = 0",
        conversationId,
      );
      if (conversation === undefined) return;
      if (conversation.kind !== "dm" && conversation.kind !== "group") return;
      if (!access.isMember(conversationId, userId)) return;

      // Notes to self (`D-36`): nobody else is there to see the badge.
      const otherMember = db.get<{ ok: number }>(
        `SELECT 1 AS ok
           FROM conversation_members
          WHERE conversation_id = ? AND user_id <> ?
          LIMIT 1`,
        conversationId,
        userId,
      );
      if (otherMember === undefined) return;

      const at = now();
      const key = `${conversationId}:${userId}`;
      if (active) {
        const last = lastBroadcastAt.get(key);
        if (last !== undefined && at - last < windowMs) return;
        lastBroadcastAt.set(key, at);
      } else {
        lastBroadcastAt.delete(key);
      }

      hub.broadcast(conversationId, {
        t: "activity",
        conversationId,
        userId,
        kind: "recording",
        active,
        until: active ? at + ttlMs : at,
      });

      if (lastBroadcastAt.size > THROTTLE_ENTRIES_BOUND) {
        for (const [entryKey, sentAt] of lastBroadcastAt) {
          if (at - sentAt >= windowMs) lastBroadcastAt.delete(entryKey);
        }
      }
    },
  };
}
