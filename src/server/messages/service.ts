/**
 * Messages: send, edit, soft delete, history pages and reactions.
 *
 * Every function takes the acting user and runs the conversation membership
 * check itself (`assertMember`), so no route can forget it. A deleted message
 * is invisible to this module: pages and reactions filter `deleted_at`, the FTS
 * row is removed, and its attachment rows stay claimed but unreachable
 * (`D-10`, `docs/02-architecture.md` §7).
 *
 * Sends are one transaction: message row, attachment claim, mentions and the
 * FTS row commit together, and the `message.new` frame is published afterwards
 * (`NFR-6`).
 */
import type {
  Attachment,
  AttachmentKind,
  MentionSpan,
  Message,
  Reaction,
  TranscriptionStatus,
} from "../../shared/types.js";
import { enqueueAgentRuns, type EnqueuedRun } from "../agents/queue.js";
import type { ConversationService } from "../conversations/service.js";
import type { Db, SqlValue } from "../db.js";
import { AppError } from "../errors.js";
import { emitEvent, type EventLogger } from "../observability/events.js";
import type { Hub } from "../realtime/hub.js";

/** FR-15: text up to 8,000 characters (counted by code point). */
export const MAX_BODY_LENGTH = 8000;
/** FR-17: up to 4 images per message. */
export const MAX_ATTACHMENTS = 4;
export const DEFAULT_PAGE_SIZE = 50;
export const MAX_PAGE_SIZE = 50;

/** The quick-reaction row the UI offers; the picker may send any single emoji. */
export const QUICK_REACTIONS = ["👍", "❤️", "😂", "😮", "😢", "🎉", "🔥", "👀"] as const;

export interface SendInput {
  body?: string;
  attachmentIds?: number[];
}

export interface PageInput {
  /** Older than this message id (newest-first page). */
  before?: number;
  /** Newer than this message id (ascending gap fill). */
  after?: number;
  limit?: number;
}

/** Transcription state a fresh device needs to render a voice note immediately. */
export interface AttachmentTranscription {
  status: TranscriptionStatus;
  text: string | null;
  language: string | null;
  confidence: number | null;
}

export interface MessageAttachment extends Attachment {
  /** Null for images/GIFs and while no `transcriptions` row exists. */
  transcription: AttachmentTranscription | null;
}

/**
 * The message DTO as this module builds it: the shared `Message` plus per-attachment
 * transcription state. Frames stay `Message` (the protocol schema strips the extra
 * field); the REST surfaces carry it so a reload does not wait for a live frame.
 */
export interface MessageView extends Omit<Message, "attachments" | "mentionSpans"> {
  attachments: MessageAttachment[];
  /** Every `@handle` that resolved to an active user, in text order. */
  mentionSpans: MentionSpan[];
}

export interface MessagePage {
  /** Ordered as queried: newest first for `before`/default, oldest first for `after`. */
  messages: MessageView[];
  hasMore: boolean;
}

export interface DeleteResult {
  conversationId: number;
  messageId: number;
}

export interface MessageService {
  send(authorId: number, conversationId: number, input: SendInput): MessageView;
  edit(authorId: number, messageId: number, body: string): MessageView;
  softDelete(actorId: number, messageId: number): DeleteResult;
  page(viewerId: number, conversationId: number, input: PageInput): MessagePage;
  /** Returns the message with its aggregated reactions after the toggle. */
  toggleReaction(userId: number, messageId: number, emoji: string): MessageView;
}

export interface MessageServiceOptions {
  db: Db;
  hub: Hub;
  conversations: ConversationService;
  now?: () => number;
  /** Structured events (`observability/events.ts`); absent means silent. */
  logger?: EventLogger;
}

interface MessageDbRow {
  id: number;
  conversation_id: number;
  author_id: number;
  body: string;
  created_at: number;
  edited_at: number | null;
  deleted_at: number | null;
}

interface AttachmentDbRow {
  id: number;
  message_id: number | null;
  uploaded_by: number;
  kind: AttachmentKind;
  storage_key: string;
  mime: string;
  bytes: number;
  width: number | null;
  height: number | null;
  duration_ms: number | null;
  created_at: number;
}

interface MentionRow {
  message_id: number;
  user_id: number;
}

interface ReactionRow {
  message_id: number;
  user_id: number;
  emoji: string;
}

interface TranscriptionDbRow {
  attachment_id: number;
  status: TranscriptionStatus;
  text: string | null;
  language: string | null;
  confidence: number | null;
}

function placeholders(count: number): string {
  return Array.from({ length: count }, () => "?").join(",");
}

function uniqueIds(ids: readonly number[] | undefined): number[] {
  if (ids === undefined) return [];
  return [...new Set(ids)];
}

interface MentionMatch {
  handle: string;
  /** Index of the `@` in the body. */
  start: number;
  /** `@` plus the handle. */
  length: number;
}

/**
 * `@handle` tokens with a word boundary on both sides: the character before the
 * `@` is not a word character, and the token is not continued by one. Offsets
 * are string indices into the body; the handle is lower-cased for lookup.
 */
function parseMentions(body: string): MentionMatch[] {
  const matches: MentionMatch[] = [];
  for (const match of body.matchAll(/(?:^|[^\w])@([a-z0-9_]{3,32})\b/gi)) {
    const handle = match[1];
    if (handle === undefined) continue;
    const length = handle.length + 1;
    matches.push({
      handle: handle.toLowerCase(),
      start: match.index + match[0].length - length,
      length,
    });
  }
  return matches;
}

const graphemeSegmenter = new Intl.Segmenter("en", { granularity: "grapheme" });

/** One grapheme that is a symbol, not a letter/digit/punctuation/space. */
function validateReactionEmoji(emoji: string): void {
  if (QUICK_REACTIONS.some((allowed) => allowed === emoji)) return;
  const single = [...graphemeSegmenter.segment(emoji)].length === 1;
  if (!single || Array.from(emoji).length > 16 || /[\p{L}\p{N}\p{P}\p{Z}]/u.test(emoji)) {
    throw new AppError("invalid_emoji", "React with a single emoji", 400);
  }
}

export function createMessageService(options: MessageServiceOptions): MessageService {
  const { db, hub, conversations } = options;
  const clock = options.now ?? Date.now;
  const logger = options.logger;

  function readMessageRow(messageId: number): MessageDbRow {
    const row = db.get<MessageDbRow>(
      `SELECT id, conversation_id, author_id, body, created_at, edited_at, deleted_at
         FROM messages WHERE id = ?`,
      messageId,
    );
    if (row === undefined) throw new AppError("not_found", "Not found", 404);
    return row;
  }

  /** Batch-loads attachments (with transcription state), mentions and reactions. */
  function loadMessages(rows: MessageDbRow[]): MessageView[] {
    if (rows.length === 0) return [];
    const ids = rows.map((row) => row.id);
    const ph = placeholders(ids.length);

    const attachmentRows = db.all<AttachmentDbRow>(
      `SELECT id, message_id, uploaded_by, kind, storage_key, mime, bytes,
              width, height, duration_ms, created_at
         FROM attachments
        WHERE message_id IN (${ph})
        ORDER BY id`,
      ...ids,
    );
    const transcriptions = new Map<number, AttachmentTranscription>();
    if (attachmentRows.length > 0) {
      const attachmentIds = attachmentRows.map((row) => row.id);
      const transcriptionPh = placeholders(attachmentIds.length);
      for (const row of db.all<TranscriptionDbRow>(
        `SELECT attachment_id, status, text, language, confidence
           FROM transcriptions
          WHERE attachment_id IN (${transcriptionPh})`,
        ...attachmentIds,
      )) {
        transcriptions.set(row.attachment_id, {
          status: row.status,
          text: row.text,
          language: row.language,
          confidence: row.confidence,
        });
      }
    }

    const attachmentsByMessage = new Map<number, MessageAttachment[]>();
    for (const row of attachmentRows) {
      if (row.message_id === null) continue; // drafts never appear here
      const attachments = attachmentsByMessage.get(row.message_id) ?? [];
      attachments.push({
        id: row.id,
        kind: row.kind,
        mime: row.mime,
        bytes: row.bytes,
        width: row.width,
        height: row.height,
        durationMs: row.duration_ms,
        url: `/media/${row.id}`,
        transcription: transcriptions.get(row.id) ?? null,
      });
      attachmentsByMessage.set(row.message_id, attachments);
    }

    const mentionsByMessage = new Map<number, number[]>();
    for (const row of db.all<MentionRow>(
      `SELECT message_id, user_id FROM message_mentions
        WHERE message_id IN (${ph})
        ORDER BY message_id, user_id`,
      ...ids,
    )) {
      const mentions = mentionsByMessage.get(row.message_id) ?? [];
      mentions.push(row.user_id);
      mentionsByMessage.set(row.message_id, mentions);
    }

    const mentionSpansByMessage = new Map<number, MentionSpan[]>();
    for (const row of db.all<{
      message_id: number;
      user_id: number;
      start: number;
      length: number;
    }>(
      `SELECT message_id, user_id, start, length FROM message_mention_spans
        WHERE message_id IN (${ph})
        ORDER BY message_id, start`,
      ...ids,
    )) {
      const spans = mentionSpansByMessage.get(row.message_id) ?? [];
      spans.push({ userId: row.user_id, start: row.start, length: row.length });
      mentionSpansByMessage.set(row.message_id, spans);
    }

    const reactionsByMessage = new Map<number, Reaction[]>();
    for (const row of db.all<ReactionRow>(
      `SELECT message_id, user_id, emoji FROM reactions
        WHERE message_id IN (${ph})
        ORDER BY message_id, emoji, created_at, user_id`,
      ...ids,
    )) {
      const reactions = reactionsByMessage.get(row.message_id) ?? [];
      const last = reactions.at(-1);
      if (last !== undefined && last.emoji === row.emoji) last.userIds.push(row.user_id);
      else reactions.push({ emoji: row.emoji, userIds: [row.user_id] });
      reactionsByMessage.set(row.message_id, reactions);
    }

    return rows.map((row) => ({
      id: row.id,
      conversationId: row.conversation_id,
      authorId: row.author_id,
      body: row.body,
      createdAt: row.created_at,
      editedAt: row.edited_at,
      deletedAt: row.deleted_at,
      attachments: attachmentsByMessage.get(row.id) ?? [],
      mentions: mentionsByMessage.get(row.id) ?? [],
      mentionSpans: mentionSpansByMessage.get(row.id) ?? [],
      reactions: reactionsByMessage.get(row.id) ?? [],
    }));
  }

  /** handle → active user id; unknown and deactivated handles are absent. */
  interface ResolvedMention {
    id: number;
    kind: string;
  }

  function resolveMentions(matches: MentionMatch[]): Map<string, ResolvedMention> {
    const handles = [...new Set(matches.map((match) => match.handle))];
    if (handles.length === 0) return new Map();
    const ph = placeholders(handles.length);
    return new Map(
      db
        .all<{ id: number; handle: string; kind: string }>(
          `SELECT id, handle, kind FROM users WHERE handle IN (${ph}) AND is_active = 1`,
          ...handles,
        )
        .map((row) => [row.handle, { id: row.id, kind: row.kind }]),
    );
  }

  /** Records where each resolved mention sits; unknown handles are skipped. */
  function insertMentionSpans(
    messageId: number,
    matches: MentionMatch[],
    resolved: Map<string, ResolvedMention>,
  ): void {
    for (const match of matches) {
      const user = resolved.get(match.handle);
      if (user === undefined) continue;
      db.run(
        `INSERT OR IGNORE INTO message_mention_spans
           (message_id, user_id, start, length)
         VALUES (?, ?, ?, ?)`,
        messageId,
        user.id,
        match.start,
        match.length,
      );
    }
  }

  /** Writes mention rows only for users who can read the conversation already. */
  function insertMentionRows(
    messageId: number,
    conversationId: number,
    authorId: number,
    userIds: number[],
  ): void {
    const others = userIds.filter((userId) => userId !== authorId);
    if (others.length === 0) return;
    const ph = placeholders(others.length);
    const members = db.all<{ user_id: number }>(
      `SELECT user_id FROM conversation_members
        WHERE conversation_id = ? AND user_id IN (${ph})`,
      conversationId,
      ...others,
    );
    for (const row of members) {
      db.run(
        `INSERT OR IGNORE INTO message_mentions (message_id, user_id) VALUES (?, ?)`,
        messageId,
        row.user_id,
      );
    }
  }

  function claimAttachments(messageId: number, authorId: number, attachmentIds: number[]): void {
    if (attachmentIds.length === 0) return;
    const ph = placeholders(attachmentIds.length);
    const owned = db.all<{ id: number }>(
      `SELECT id FROM attachments
        WHERE id IN (${ph}) AND uploaded_by = ? AND message_id IS NULL`,
      ...attachmentIds,
      authorId,
    );
    if (owned.length !== attachmentIds.length) {
      throw new AppError(
        "invalid_attachment",
        "Attachment is missing, already used, or not yours",
        400,
      );
    }
    const claimed = db.run(
      `UPDATE attachments SET message_id = ?
        WHERE id IN (${ph}) AND uploaded_by = ? AND message_id IS NULL`,
      messageId,
      ...attachmentIds,
      authorId,
    );
    if (claimed.changes !== attachmentIds.length) {
      throw new AppError("invalid_attachment", "Attachment was claimed concurrently", 409);
    }
  }

  function send(authorId: number, conversationId: number, input: SendInput): MessageView {
    const context = conversations.assertMember(conversationId, authorId);
    const { conversation } = context;
    if (conversation.isArchived && !context.isAdmin) {
      throw new AppError("archived", "Channel is archived and read-only", 403);
    }
    if (
      conversation.kind === "channel" &&
      conversation.postPolicy === "admins" &&
      !context.isAdmin
    ) {
      throw new AppError("post_forbidden", "Only admins post in this channel", 403);
    }

    const body = input.body ?? "";
    if (Array.from(body).length > MAX_BODY_LENGTH) {
      throw new AppError("message_too_long", `Body exceeds ${MAX_BODY_LENGTH} characters`, 400);
    }
    const attachmentIds = uniqueIds(input.attachmentIds);
    if (attachmentIds.length > MAX_ATTACHMENTS) {
      throw new AppError("invalid_attachment", `At most ${MAX_ATTACHMENTS} attachments`, 400);
    }
    if (body.trim() === "" && attachmentIds.length === 0) {
      throw new AppError("empty_message", "A message needs text or an attachment", 400);
    }

    const createdAt = clock();
    let queuedRuns: EnqueuedRun[] = [];
    const messageId = db.transaction(() => {
      // The cursor for a mentioned channel newcomer: everything up to just
      // before this message is history, this message is the unread one.
      const priorMax =
        db.get<{ id: number | null }>(
          `SELECT MAX(id) AS id FROM messages WHERE conversation_id = ?`,
          conversationId,
        )?.id ?? null;

      const inserted = db.run(
        `INSERT INTO messages (conversation_id, author_id, body, created_at)
         VALUES (?, ?, ?, ?)`,
        conversationId,
        authorId,
        body,
        createdAt,
      );
      const id = Number(inserted.lastInsertRowid);
      claimAttachments(id, authorId, attachmentIds);

      if (body.trim() !== "") {
        db.run(`INSERT INTO messages_fts (body, message_id) VALUES (?, ?)`, body, id);
        const matches = parseMentions(body);
        const resolved = resolveMentions(matches);
        const resolvedUsers = [
          ...new Map([...resolved.values()].map((user) => [user.id, user])).values(),
        ];
        const candidates = resolvedUsers.map((user) => user.id);
        if (conversation.kind === "channel") {
          // A mention in a channel is a product signal to the person: give them
          // the membership row (unread starts at the mention) if they had none.
          // Agents are provisioned by admins, so a mention never adds one.
          for (const user of resolvedUsers) {
            if (user.kind !== "person") continue;
            db.run(
              `INSERT OR IGNORE INTO conversation_members
                 (conversation_id, user_id, role, joined_at, last_read_message_id)
               VALUES (?, ?, 'member', ?, ?)`,
              conversationId,
              user.id,
              createdAt,
              priorMax,
            );
          }
        }
        insertMentionRows(id, conversationId, authorId, candidates);
        insertMentionSpans(id, matches, resolved);
        // One pending run per eligible agent; the queue insert commits with the
        // message, and a reply authored by an agent can never enqueue another.
        enqueueAgentRuns(db, {
          messageId: id,
          conversationId,
          authorId,
          mentionedUserIds: candidates,
          at: createdAt,
        }).forEach((run) => queuedRuns.push(run));
      }
      return id;
    });

    const message = loadMessages([readMessageRow(messageId)])[0];
    hub.broadcast(conversationId, { t: "message.new", conversationId, message });
    emitEvent(logger, "message.sent", {
      messageId,
      conversationId,
      conversationKind: conversation.kind,
      authorId,
      chars: Array.from(body).length,
      attachmentKinds: message.attachments.map((attachment) => attachment.kind).join(","),
      mentions: message.mentionSpans.length,
    });
    for (const run of queuedRuns) {
      emitEvent(logger, "agent.run_queued", {
        runId: run.runId,
        agentId: run.agentId,
        conversationId,
        messageId,
      });
    }
    return message;
  }

  function edit(authorId: number, messageId: number, body: string): MessageView {
    const row = readMessageRow(messageId);
    if (row.deleted_at !== null) throw new AppError("not_found", "Not found", 404);
    const context = conversations.assertMember(row.conversation_id, authorId);
    if (row.author_id !== authorId) {
      throw new AppError("forbidden", "Only the author can edit a message", 403);
    }
    if (context.conversation.isArchived && !context.isAdmin) {
      throw new AppError("archived", "Channel is archived and read-only", 403);
    }
    if (body.trim() === "" || Array.from(body).length > MAX_BODY_LENGTH) {
      throw new AppError("validation", `Body must be 1–${MAX_BODY_LENGTH} characters`, 400);
    }

    const editedAt = clock();
    db.transaction(() => {
      db.run(
        `UPDATE messages SET body = ?, edited_at = ? WHERE id = ? AND deleted_at IS NULL`,
        body,
        editedAt,
        messageId,
      );
      db.run(`DELETE FROM messages_fts WHERE CAST(message_id AS INTEGER) = ?`, messageId);
      db.run(`INSERT INTO messages_fts (body, message_id) VALUES (?, ?)`, body, messageId);
      // Mentions follow the current text; an edit cannot widen who may read it.
      db.run(`DELETE FROM message_mentions WHERE message_id = ?`, messageId);
      db.run(`DELETE FROM message_mention_spans WHERE message_id = ?`, messageId);
      const matches = parseMentions(body);
      const resolved = resolveMentions(matches);
      const candidates = [...new Set([...resolved.values()].map((user) => user.id))];
      insertMentionRows(messageId, row.conversation_id, authorId, candidates);
      insertMentionSpans(messageId, matches, resolved);
    });

    const message = loadMessages([readMessageRow(messageId)])[0];
    hub.broadcast(row.conversation_id, {
      t: "message.updated",
      conversationId: row.conversation_id,
      message,
    });
    emitEvent(logger, "message.edited", {
      messageId,
      conversationId: row.conversation_id,
      authorId,
      chars: Array.from(body).length,
    });
    return message;
  }

  function softDelete(actorId: number, messageId: number): DeleteResult {
    const row = readMessageRow(messageId);
    if (row.deleted_at !== null) throw new AppError("not_found", "Not found", 404);
    const context = conversations.assertMember(row.conversation_id, actorId);
    if (row.author_id !== actorId && !context.isAdmin) {
      throw new AppError("forbidden", "Only the author or an admin can delete a message", 403);
    }
    if (context.conversation.isArchived && !context.isAdmin) {
      throw new AppError("archived", "Channel is archived and read-only", 403);
    }

    db.transaction(() => {
      db.run(
        `UPDATE messages SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL`,
        clock(),
        messageId,
      );
      // A deleted message must never come back from search or render a stale
      // mention (`D-10`); spans are derived data, like the FTS row. The body,
      // mentions and attachment rows stay for history.
      db.run(`DELETE FROM messages_fts WHERE CAST(message_id AS INTEGER) = ?`, messageId);
      db.run(`DELETE FROM message_mention_spans WHERE message_id = ?`, messageId);
    });

    hub.broadcast(row.conversation_id, {
      t: "message.deleted",
      conversationId: row.conversation_id,
      messageId,
    });
    emitEvent(logger, "message.deleted", {
      messageId,
      conversationId: row.conversation_id,
      actorId,
      byAdmin: row.author_id !== actorId && context.isAdmin,
    });
    return { conversationId: row.conversation_id, messageId };
  }

  function page(viewerId: number, conversationId: number, input: PageInput): MessagePage {
    if (input.before !== undefined && input.after !== undefined) {
      throw new AppError("validation", "before and after are mutually exclusive", 400);
    }
    // Also performs the membership check; opening a channel creates its row.
    conversations.openForRead(conversationId, viewerId);

    const limit = Math.min(Math.max(input.limit ?? DEFAULT_PAGE_SIZE, 1), MAX_PAGE_SIZE);
    const params: SqlValue[] = [conversationId];
    let sql = `SELECT id, conversation_id, author_id, body, created_at, edited_at, deleted_at
                 FROM messages m
                WHERE m.conversation_id = ? AND m.deleted_at IS NULL`;
    if (input.before !== undefined) {
      sql += ` AND m.id < ?`;
      params.push(input.before);
    }
    if (input.after !== undefined) {
      sql += ` AND m.id > ?`;
      params.push(input.after);
    }
    // Ids are the cursor, never timestamps: duplicate `created_at` stays stable.
    const direction = input.after === undefined ? "DESC" : "ASC";
    sql += ` ORDER BY m.id ${direction} LIMIT ?`;
    params.push(limit + 1);

    const rows = db.all<MessageDbRow>(sql, ...params);
    const hasMore = rows.length > limit;
    return { messages: loadMessages(hasMore ? rows.slice(0, limit) : rows), hasMore };
  }

  function toggleReaction(userId: number, messageId: number, emoji: string): MessageView {
    validateReactionEmoji(emoji);
    const row = readMessageRow(messageId);
    if (row.deleted_at !== null) throw new AppError("not_found", "Not found", 404);
    const context = conversations.assertMember(row.conversation_id, userId);
    if (context.conversation.isArchived && !context.isAdmin) {
      throw new AppError("archived", "Channel is archived and read-only", 403);
    }

    db.transaction(() => {
      const existing = db.get<{ ok: number }>(
        `SELECT 1 AS ok FROM reactions
          WHERE message_id = ? AND user_id = ? AND emoji = ?`,
        messageId,
        userId,
        emoji,
      );
      if (existing === undefined) {
        db.run(
          `INSERT INTO reactions (message_id, user_id, emoji, created_at) VALUES (?, ?, ?, ?)`,
          messageId,
          userId,
          emoji,
          clock(),
        );
      } else {
        db.run(
          `DELETE FROM reactions WHERE message_id = ? AND user_id = ? AND emoji = ?`,
          messageId,
          userId,
          emoji,
        );
      }
    });

    const message = loadMessages([readMessageRow(messageId)])[0];
    hub.broadcast(row.conversation_id, {
      t: "message.updated",
      conversationId: row.conversation_id,
      message,
    });
    return message;
  }

  return { send, edit, softDelete, page, toggleReaction };
}
