/**
 * Domain and DTO types, named after `CONTEXT.md`.
 *
 * Rules that hold for every type here:
 * - timestamps are integer epoch milliseconds, UTC;
 * - `storage_key` values never cross the wire — attachments carry a `/media/:id` URL instead;
 * - a message with a non-null `deletedAt` is never returned by any read path (`D-10`).
 */

export type UserId = number;
export type SessionId = number;
export type ConversationId = number;
export type MessageId = number;
export type AttachmentId = number;

/** Live connection state; derived from sockets, never hand-set. */
export type Presence = "online" | "away" | "offline";

export type ConversationKind = "dm" | "group" | "channel" | "self";

/** Who may post in a channel. Groups and DMs are always open to their members. */
export type PostPolicy = "everyone" | "admins";

export type MembershipRole = "owner" | "member";

export type AttachmentKind = "image" | "gif" | "voice";

export type TranscriptionStatus = "pending" | "running" | "done" | "failed";

/** Per-user preference for where transcript text appears (`D-26`). */
export type TranscriptMode = "on-play" | "below" | "hidden";

/** `light` / `dark` pick one half of a palette pair; `system` follows the OS. */
export type ThemeMode = "light" | "dark" | "system";

/** A registered person as stored. Never serialise this: it carries the hash. */
export interface User {
  id: UserId;
  handle: string;
  displayName: string;
  passwordHash: string;
  avatarKey: string | null;
  statusText: string | null;
  isAdmin: boolean;
  isActive: boolean;
  createdAt: number;
  lastSeenAt: number | null;
}

/** What any other registered user may see. */
export interface PublicUser {
  id: UserId;
  handle: string;
  displayName: string;
  /** Same-origin URL for the avatar image, or null for the placeholder. */
  avatarUrl: string | null;
  statusText: string | null;
  presence: Presence;
  lastSeenAt: number | null;
}

/** A user's per-account preferences (not per-device). */
export interface UserPreferences {
  /** A `vuedemonde` theme id; validated client-side against `THEME_IDS`. */
  theme: string;
  themeMode: ThemeMode;
  transcriptMode: TranscriptMode;
}

export interface Membership {
  conversationId: ConversationId;
  userId: UserId;
  role: MembershipRole;
  joinedAt: number;
  lastReadMessageId: MessageId | null;
  mutedUntil: number | null;
}

export interface Conversation {
  id: ConversationId;
  kind: ConversationKind;
  name: string | null;
  avatarKey: string | null;
  postPolicy: PostPolicy;
  isArchived: boolean;
  createdBy: UserId;
  createdAt: number;
  /** DMs only: `min(userId):max(userId)`, unique across conversations. */
  dmKey: string | null;
}

/** Wire-shape attachment. `url` is `/media/<id>`, never a storage path. */
export interface Attachment {
  id: AttachmentId;
  kind: AttachmentKind;
  mime: string;
  bytes: number;
  width: number | null;
  height: number | null;
  durationMs: number | null;
  url: string;
}

/** The `attachments` row behind an `Attachment`, including its storage key.
 * Server-side only; map it to `Attachment` before it leaves the process. */
export interface AttachmentRow extends Attachment {
  messageId: MessageId | null;
  /** The account that uploaded the bytes; drafts are claimed later. */
  uploadedBy: UserId;
  storageKey: string;
  createdAt: number;
}

export interface Message {
  id: MessageId;
  conversationId: ConversationId;
  authorId: UserId;
  body: string;
  createdAt: number;
  editedAt: number | null;
  /** Retained server-side for `D-10`; read paths filter these rows out. */
  deletedAt: number | null;
  attachments: Attachment[];
  /** Users mentioned with `@handle` (`D-11`). */
  mentions: UserId[];
  /** Aggregated: one entry per emoji, with the users who reacted. */
  reactions: Reaction[];
}

/** Transcription of a voice note. Belongs to the attachment, not the message. */
export interface Transcription {
  attachmentId: AttachmentId;
  status: TranscriptionStatus;
  text: string | null;
  language: string | null;
  engine: string | null;
  model: string | null;
  confidence: number | null;
  error: string | null;
  attempts: number;
  startedAt: number | null;
  finishedAt: number | null;
}

export interface Reaction {
  emoji: string;
  userIds: UserId[];
}

/** One signed-in device, as shown in the settings session list. */
export interface SessionInfo {
  id: SessionId;
  createdAt: number;
  lastUsedAt: number;
  expiresAt: number;
  /** Human-readable device line derived from the user agent. */
  device: string | null;
  userAgent: string | null;
  /** True for the session making this request. */
  current: boolean;
}

/** The body of every non-2xx JSON response. */
export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
  };
}
