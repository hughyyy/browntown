/**
 * The `attachments` row and the draft-upload lifecycle (`docs/02` §3–§4).
 *
 * Bytes land first with `message_id = NULL`; CHAT-SERVER claims the draft in the
 * send transaction (`attachmentIds` must be `uploaded_by` the author and
 * unclaimed). Until then a draft is only reachable through its own message, so
 * `/media/:id` answers 404 for it — a draft has no conversation to check.
 *
 * `storage_key` never leaves this module except as a path handed to
 * `MediaStore.openMedia`; the API speaks `/media/:id`.
 */
import type { AttachmentKind } from "../../shared/types.js";
import type { Db } from "../db.js";

/** What an uploader knows when it inserts a row. */
export interface DraftAttachmentInput {
  uploadedBy: number;
  kind: AttachmentKind;
  storageKey: string;
  mime: string;
  bytes: number;
  width?: number | null;
  height?: number | null;
  durationMs?: number | null;
}

/** The columns `/media/:id` needs, joined to the message that owns them. */
export interface ServableAttachment {
  id: number;
  kind: AttachmentKind;
  storageKey: string;
  mime: string;
  bytes: number;
  conversationId: number;
  messageDeletedAt: number | null;
}

/** Inserts an unattached row and returns its id. */
export function insertDraftAttachment(
  db: Db,
  input: DraftAttachmentInput,
  now: number = Date.now(),
): number {
  const result = db.run(
    `INSERT INTO attachments
       (message_id, uploaded_by, kind, storage_key, mime, bytes, width, height, duration_ms, created_at)
     VALUES (NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    input.uploadedBy,
    input.kind,
    input.storageKey,
    input.mime,
    input.bytes,
    input.width ?? null,
    input.height ?? null,
    input.durationMs ?? null,
    now,
  );
  return Number(result.lastInsertRowid);
}

/**
 * The attachment plus the conversation it belongs to, or undefined when there
 * is no such row or no message has claimed it yet. Authorization is the
 * caller's next step (`access.isMember`); a soft-deleted message is reported,
 * not filtered, so the route can answer 404 without a second query.
 */
export function findServableAttachment(
  db: Db,
  id: number,
): ServableAttachment | undefined {
  const row = db.get<{
    id: number;
    kind: AttachmentKind;
    storage_key: string;
    mime: string;
    bytes: number;
    conversation_id: number;
    deleted_at: number | null;
  }>(
    `SELECT a.id            AS id,
            a.kind          AS kind,
            a.storage_key   AS storage_key,
            a.mime          AS mime,
            a.bytes         AS bytes,
            m.conversation_id AS conversation_id,
            m.deleted_at    AS deleted_at
       FROM attachments a
       JOIN messages m ON m.id = a.message_id
      WHERE a.id = ?`,
    id,
  );
  if (row === undefined) return undefined;
  return {
    id: row.id,
    kind: row.kind,
    storageKey: row.storage_key,
    mime: row.mime,
    bytes: row.bytes,
    conversationId: row.conversation_id,
    messageDeletedAt: row.deleted_at,
  };
}

/** The caller's own unclaimed image draft, for `GET /api/uploads/:id/preview`. */
export interface OwnDraftPreview {
  id: number;
  storageKey: string;
  mime: string;
}

/**
 * Looks up an image draft belonging to `uploaderId` that no message has claimed
 * yet. Any other row (someone else's, claimed, non-image, missing) is
 * indistinguishable from absent and answers 404 at the route.
 */
export function findOwnDraftPreview(
  db: Db,
  id: number,
  uploaderId: number,
): OwnDraftPreview | undefined {
  const row = db.get<{ id: number; storage_key: string; mime: string }>(
    `SELECT id, storage_key, mime
       FROM attachments
      WHERE id = ?
        AND uploaded_by = ?
        AND message_id IS NULL
        AND kind IN ('image', 'gif')
        AND mime LIKE 'image/%'`,
    id,
    uploaderId,
  );
  if (row === undefined) return undefined;
  return { id: row.id, storageKey: row.storage_key, mime: row.mime };
}

/** `/media/<id>` — the only address a client ever sees for stored bytes. */
export function attachmentUrl(id: number): string {
  return `/media/${id}`;
}
