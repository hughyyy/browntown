/**
 * Typing indicators (`FR-26`): `{t:'typing', conversationId}` in, one
 * `{t:'typing', conversationId, userId, until}` broadcast out.
 *
 * Accepted only from members of a DM or group — channels never show a typing
 * indicator, so a channel frame is dropped rather than filtered later. A member
 * may call the frame as often as their client likes; the server keeps one
 * broadcast per user per conversation per three seconds and stamps
 * `until = now + 6000`, so the receiver's indicator expires even if the last
 * frame is lost.
 */
import type { Access } from "../access.js";
import type { Db } from "../db.js";
import type { Hub } from "./hub.js";

/** One broadcast per user per conversation per window (`FR-26`). */
const TYPING_WINDOW_MS = 3_000;

/** How long a receiver should show the indicator (`FR-26`). */
const TYPING_TTL_MS = 6_000;

/** Stop remembering throttles once the map is far larger than a real group. */
const THROTTLE_ENTRIES_BOUND = 10_000;

export interface TypingOptions {
  db: Db;
  access: Access;
  hub: Hub;
  now?: () => number;
  windowMs?: number;
  ttlMs?: number;
}

export interface TypingService {
  /** Handles one validated `typing` frame; drops it when the rules forbid it. */
  handle(userId: number, conversationId: number): void;
}

export function createTyping(options: TypingOptions): TypingService {
  const { db, access, hub, now = Date.now } = options;
  const windowMs = options.windowMs ?? TYPING_WINDOW_MS;
  const ttlMs = options.ttlMs ?? TYPING_TTL_MS;
  /** key `conversationId:userId` → last broadcast time. */
  const lastBroadcastAt = new Map<string, number>();

  return {
    handle(userId: number, conversationId: number): void {
      // Membership alone would accept channels (every user is a member there),
      // so the kind is read first.
      const conversation = db.get<{ kind: string }>(
        "SELECT kind FROM conversations WHERE id = ? AND is_archived = 0",
        conversationId,
      );
      if (conversation === undefined) return;
      if (conversation.kind !== "dm" && conversation.kind !== "group") return;
      if (!access.isMember(conversationId, userId)) return;

      const at = now();
      const key = `${conversationId}:${userId}`;
      const last = lastBroadcastAt.get(key);
      if (last !== undefined && at - last < windowMs) return;

      lastBroadcastAt.set(key, at);
      hub.broadcast(conversationId, {
        t: "typing",
        conversationId,
        userId,
        until: at + ttlMs,
      });

      if (lastBroadcastAt.size > THROTTLE_ENTRIES_BOUND) {
        for (const [entryKey, sentAt] of lastBroadcastAt) {
          if (at - sentAt >= windowMs) lastBroadcastAt.delete(entryKey);
        }
      }
    },
  };
}
