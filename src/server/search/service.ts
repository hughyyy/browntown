/**
 * Full-text search over message text and voice-note transcripts (`FR-27`).
 *
 * Both FTS tables are unioned at query time: `messages_fts` is written by the
 * messages module and deleted on soft delete; `transcriptions_fts` is written by
 * the STT worker when a transcript lands. Every branch joins the conversation
 * and applies `READABLE_CONVERSATION_PREDICATE`, so a non-member's text never
 * reaches a result row and a deleted message's text or transcript never does
 * either, whatever the FTS indices still hold (`NFR-3`, `D-10`).
 *
 * Results are de-duplicated by message: a message that matches both its text and
 * its transcript appears once, preferring the text hit.
 */
import {
  READABLE_CONVERSATION_PREDICATE,
  type ConversationService,
} from "../conversations/service.js";
import type { Db, SqlValue } from "../db.js";
import { AppError } from "../errors.js";

export const MAX_SEARCH_RESULTS = 50;
/** FTS5 `snippet()` markers; the client renders the rest as text. */
const SNIPPET_OPEN = "<mark>";
const SNIPPET_CLOSE = "</mark>";

export type SearchSource = "message" | "transcript";

export interface SearchHit {
  messageId: number;
  conversationId: number;
  authorId: number;
  createdAt: number;
  source: SearchSource;
  /** Matched text with `<mark>` around each term. */
  snippet: string;
  /** Set for a transcript hit: the voice note that was transcribed. */
  attachmentId: number | null;
}

export interface SearchParams {
  q: string;
  conversationId?: number;
  authorId?: number;
  limit?: number;
}

export interface SearchService {
  search(viewerId: number, params: SearchParams): SearchHit[];
}

export interface SearchServiceOptions {
  db: Db;
  conversations: ConversationService;
}

interface BaseHitRow {
  message_id: number;
  conversation_id: number;
  author_id: number;
  created_at: number;
  snippet: string;
  score: number;
}

interface TranscriptHitRow extends BaseHitRow {
  attachment_id: number;
}

interface RankedHit extends SearchHit {
  score: number;
}

/**
 * Turns free text into a quoted FTS5 expression: every term is a quoted token,
 * so operators and quotes in user input can never break the query.
 */
function ftsQuery(q: string): string {
  const terms = q
    .trim()
    .split(/\s+/)
    .filter((term) => term !== "")
    .slice(0, 8);
  if (terms.length === 0) {
    throw new AppError("validation", "Search needs a term", 400);
  }
  return terms.map((term) => `"${term.replaceAll('"', '""')}"`).join(" ");
}

export function createSearchService(options: SearchServiceOptions): SearchService {
  const { db, conversations } = options;

  return {
    search(viewerId: number, params: SearchParams): SearchHit[] {
      const match = ftsQuery(params.q);
      if (params.conversationId !== undefined) {
        // A filter is a read: refuse it for someone who cannot read the
        // conversation rather than silently returning an empty list.
        conversations.assertMember(params.conversationId, viewerId);
      }
      const limit = Math.min(Math.max(params.limit ?? MAX_SEARCH_RESULTS, 1), MAX_SEARCH_RESULTS);

      const filters: string[] = [];
      const filterParams: SqlValue[] = [];
      if (params.conversationId !== undefined) {
        filters.push("AND m.conversation_id = ?");
        filterParams.push(params.conversationId);
      }
      if (params.authorId !== undefined) {
        filters.push("AND m.author_id = ?");
        filterParams.push(params.authorId);
      }
      const filtersSql = filters.join("\n          ");

      const messageRows = db.all<BaseHitRow>(
        `SELECT m.id AS message_id, m.conversation_id, m.author_id, m.created_at,
                snippet(messages_fts, 0, '${SNIPPET_OPEN}', '${SNIPPET_CLOSE}', '…', 12) AS snippet,
                bm25(messages_fts) AS score
           FROM messages_fts
           JOIN messages m ON m.id = CAST(messages_fts.message_id AS INTEGER)
           JOIN conversations c ON c.id = m.conversation_id
          WHERE messages_fts MATCH ?
            AND m.deleted_at IS NULL
            AND ${READABLE_CONVERSATION_PREDICATE}
            ${filtersSql}
          ORDER BY score
          LIMIT ?`,
        match,
        viewerId,
        ...filterParams,
        limit,
      );

      const transcriptRows = db.all<TranscriptHitRow>(
        `SELECT m.id AS message_id, m.conversation_id, m.author_id, m.created_at,
                snippet(transcriptions_fts, 0, '${SNIPPET_OPEN}', '${SNIPPET_CLOSE}', '…', 12) AS snippet,
                bm25(transcriptions_fts) AS score,
                a.id AS attachment_id
           FROM transcriptions_fts
           JOIN attachments a ON a.id = CAST(transcriptions_fts.attachment_id AS INTEGER)
           JOIN messages m ON m.id = a.message_id
           JOIN conversations c ON c.id = m.conversation_id
          WHERE transcriptions_fts MATCH ?
            AND m.deleted_at IS NULL
            AND ${READABLE_CONVERSATION_PREDICATE}
            ${filtersSql}
          ORDER BY score
          LIMIT ?`,
        match,
        viewerId,
        ...filterParams,
        limit,
      );

      const merged = new Map<number, RankedHit>();
      for (const row of messageRows) {
        merged.set(row.message_id, {
          messageId: row.message_id,
          conversationId: row.conversation_id,
          authorId: row.author_id,
          createdAt: row.created_at,
          source: "message",
          snippet: row.snippet,
          attachmentId: null,
          score: row.score,
        });
      }
      for (const row of transcriptRows) {
        const existing = merged.get(row.message_id);
        if (existing !== undefined && existing.source === "message") continue;
        merged.set(row.message_id, {
          messageId: row.message_id,
          conversationId: row.conversation_id,
          authorId: row.author_id,
          createdAt: row.created_at,
          source: "transcript",
          snippet: row.snippet,
          attachmentId: row.attachment_id,
          score: row.score,
        });
      }

      return [...merged.values()]
        .sort(
          (a, b) => a.score - b.score || b.createdAt - a.createdAt || b.messageId - a.messageId,
        )
        .slice(0, limit)
        .map((hit) => ({
          messageId: hit.messageId,
          conversationId: hit.conversationId,
          authorId: hit.authorId,
          createdAt: hit.createdAt,
          source: hit.source,
          snippet: hit.snippet,
          attachmentId: hit.attachmentId,
        }));
    },
  };
}
