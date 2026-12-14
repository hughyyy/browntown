/**
 * The chat surface's view types. Wire types stay in `src/shared/types.ts`; these
 * describe only what the client keeps alongside them: the conversation summary
 * the REST routes answer with, an optimistic message, and the transcript state
 * the WebSocket is the sole live source of.
 */
import type {
  AttachmentKind,
  ConversationKind,
  MembershipRole,
  PostPolicy,
  Presence,
  TranscriptionStatus,
} from "../../shared/types";

/** The summary shape `GET /api/conversations` answers with. */
export interface ConversationMember {
  id: number;
  handle: string;
  displayName: string;
  avatarUrl: string | null;
  role: MembershipRole;
}

/** A DM's other member, carrying the presence the server derived. */
export interface ConversationPeer {
  id: number;
  handle: string;
  displayName: string;
  avatarUrl: string | null;
  presence: Presence;
}

/** `FR-13`'s last-message preview: the client words it (text, 🎤, 📷, GIF). */
export interface MessagePreview {
  id: number;
  authorId: number;
  createdAt: number;
  body: string;
  attachmentKinds: AttachmentKind[];
}

export interface ConversationSummary {
  id: number;
  kind: ConversationKind;
  name: string | null;
  avatarUrl: string | null;
  postPolicy: PostPolicy;
  isArchived: boolean;
  createdBy: number;
  createdAt: number;
  /** Channels: false until the channel has been opened once (`D-29`). */
  joined: boolean;
  role: MembershipRole | null;
  unreadCount: number;
  unreadMentions: number;
  lastMessage: MessagePreview | null;
  lastActivityAt: number;
  members: ConversationMember[];
  peer: ConversationPeer | null;
}

/** `POST /api/uploads` answers this; the draft stays unclaimed until a send. */
export interface DraftAttachment {
  id: number;
  kind: AttachmentKind;
  mime: string;
  bytes: number;
  width: number | null;
  height: number | null;
  durationMs: number | null;
  /** `/media/<id>` — 404 until the message claims it, so previews use `localUrl`. */
  url: string;
  /** `blob:` URL of the picked file, for the bubble before the row is claimed. */
  localUrl?: string | null;
}

/** One message the client is holding until the server acknowledges it. */
export interface PendingMessage {
  /** Negative local key, unique for the session. */
  localId: number;
  clientNonce: string;
  conversationId: number;
  body: string;
  attachments: DraftAttachment[];
  createdAt: number;
  status: "sending" | "failed";
  error: string | null;
}

export type TranscriptStatus = TranscriptionStatus;

/** What the client knows about one voice note's transcription. */
export interface TranscriptState {
  status: TranscriptStatus;
  text: string | null;
  /** The last failure the server or the retry route reported. */
  error: string | null;
  /** True between `retry` and the next `transcription.updated` frame. */
  retrying: boolean;
}

/** One live typing indicator (`FR-26`). */
export interface TypingEntry {
  userId: number;
  until: number;
}

/** Everyone the UI can name; seeded from summaries and filled by authors. */
export interface KnownPerson {
  id: number;
  handle: string;
  displayName: string;
  avatarUrl: string | null;
}

export type ConnectionState = "connecting" | "open" | "reconnecting" | "offline";

/** `GET /api/search` rows; `snippet` carries `<mark>` around matched terms. */
export interface SearchHit {
  messageId: number;
  conversationId: number;
  authorId: number;
  createdAt: number;
  source: "message" | "transcript";
  snippet: string;
  attachmentId: number | null;
}

/** The slice of Klipy the composer needs (`GET /api/gifs/search`). */
export interface GifItem {
  id: string;
  title: string;
  url: string;
  previewUrl: string;
  width: number;
  height: number;
  provider: "klipy";
}

export interface GifPage {
  items: GifItem[];
  next: string | null;
  attribution: { provider: "klipy"; searchPlaceholder: string; poweredBy: string };
}
