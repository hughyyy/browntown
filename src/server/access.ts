/**
 * The two authorization predicates the realtime layer needs, in one place so
 * every stream applies the same rules (`docs/02-architecture.md` §7):
 *
 * 1. conversations are readable by members; a channel is readable by every
 *    active registered user, because its membership row carries unread state,
 *    not access (`D-29`, `D-30`);
 * 2. a session is live only while it is neither revoked nor expired.
 */
import type { Db } from "./db.js";

export interface Access {
  /** May `userId` see messages (and media) of `conversationId`? */
  isMember(conversationId: number, userId: number): boolean;
  /** Is `sessionId` still usable (not revoked, not expired)? */
  isActiveSession(sessionId: number): boolean;
}

export function createAccess(db: Db, now: () => number = Date.now): Access {
  return {
    isMember(conversationId: number, userId: number): boolean {
      const row = db.get<{ ok: number }>(
        `SELECT 1 AS ok
           FROM conversations c
          WHERE c.id = ?
            AND (
              c.kind = 'channel'
              OR EXISTS (
                SELECT 1 FROM conversation_members m
                 WHERE m.conversation_id = c.id AND m.user_id = ?
              )
            )
            AND EXISTS (SELECT 1 FROM users u WHERE u.id = ? AND u.is_active = 1)`,
        conversationId,
        userId,
        userId,
      );
      return row !== undefined;
    },

    isActiveSession(sessionId: number): boolean {
      const row = db.get<{ ok: number }>(
        `SELECT 1 AS ok
           FROM sessions
          WHERE id = ? AND revoked_at IS NULL AND expires_at > ?`,
        sessionId,
        now(),
      );
      return row !== undefined;
    },
  };
}
