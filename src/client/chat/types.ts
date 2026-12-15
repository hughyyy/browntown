/**
 * The chat surface's view types. Wire types stay in `src/shared/types.ts`; these
 * describe only what the client keeps alongside them: the conversation summary
 * the REST routes answer with, the REST message view that carries per-attachment
 * transcription state (WS frames stay the shared `Message`), an optimistic
 * message, and the transcript state the renderer reads.
 */
import type { AccountKind } from "../directory/types";
import type {
  Attachment,
  AttachmentKind,
  ConversationKind,
  MembershipRole,
  Message,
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

/** Per-attachment transcription exactly as the REST message view carries it. */
export interface AttachmentTranscription {
  status: TranscriptionStatus;
  text: string | null;
  language: string | null;
  confidence: number | null;
}

/**
 * A message as `GET /api/conversations/:id/messages` (and send/edit/reaction)
 * answers it: the shared `Message` plus the transcription the frame cannot carry.
 */
export interface MessageAttachment extends Attachment {
  /** Null for images/GIFs and while no `transcriptions` row exists. */
  transcription: AttachmentTranscription | null;
}

export interface MessageView extends Omit<Message, "attachments"> {
  attachments: MessageAttachment[];
}

/** What the client knows about one voice note's transcription. */
export interface TranscriptState {
  status: TranscriptStatus;
  text: string | null;
  /** The last failure the server or the retry route reported. */
  error: string | null;
  /** The STT engine's detected language, when the snapshot carried one. */
  language: string | null;
  /** The engine's confidence in [0, 1], when the snapshot carried one. */
  confidence: number | null;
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
  /** Missing until `/api/users/:id` answers; a summary seed does not carry it. */
  kind?: AccountKind;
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
