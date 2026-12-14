/**
 * Read cursors (`FR-14`): `{t:'read', conversationId, messageId}` in, one
 * `{t:'read.updated', conversationId, userId, messageId}` out.
 *
 * The cursor is `conversation_members.last_read_message_id`. It only moves
 * forwards: a frame that names an older message (a second tab catching up, a
 * stale retry) is dropped before the write, so a late frame can never reopen a
 * conversation that has already been read to the end. The message must belong to
 * the conversation it is reported in; a frame that points elsewhere is ignored.
 *
 * Channels are readable by everyone, but the cursor lives on the membership row
 * created when the channel is first opened (`D-29`). With no row there is
 * nothing to advance, and this module does not create one — opening a channel
 * is CHAT-SERVER's route.
 */
import type { Access } from "../access.js";
import type { Db } from "../db.js";
import type { Hub } from "./hub.js";

export interface ReadsOptions {
  db: Db;
  access: Access;
  hub: Hub;
}

export interface ReadsService {
  /** Handles one validated `read` frame; updates and publishes only if it advanced. */
  handle(userId: number, conversationId: number, messageId: number): void;
}

export function createReads(options: ReadsOptions): ReadsService {
  const { db, access, hub } = options;

  return {
    handle(userId: number, conversationId: number, messageId: number): void {
      const conversation = db.get<{ kind: string }>(
        "SELECT kind FROM conversations WHERE id = ?",
        conversationId,
      );
      if (conversation === undefined) return;
      if (!access.isMember(conversationId, userId)) return;

      const message = db.get<{ ok: number }>(
        "SELECT 1 AS ok FROM messages WHERE id = ? AND conversation_id = ?",
        messageId,
        conversationId,
      );
      if (message === undefined) return;

      const result = db.run(
        `UPDATE conversation_members
            SET last_read_message_id = ?
          WHERE conversation_id = ?
            AND user_id = ?
            AND (last_read_message_id IS NULL OR last_read_message_id < ?)`,
        messageId,
        conversationId,
        userId,
        messageId,
      );
      if (result.changes === 0) return;

      hub.broadcast(conversationId, {
        t: "read.updated",
        conversationId,
        userId,
        messageId,
      });
    },
  };
}
