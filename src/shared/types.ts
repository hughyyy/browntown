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

/** External services whose token an admin stores (`D-44`, `D-50`). */
export type ProviderName = "klipy" | "xai" | "openrouter" | "huggingface" | "scrappey";

/** Product functions that are served by a provider/model/voice (`D-44`). */
export type FunctionName = "transcription" | "agents" | "tts" | "gifs" | "web_search";

/** A provider as the console sees it: never the token itself (`D-50`). */
export interface ProviderStatus {
  provider: ProviderName;
  configured: boolean;
  updatedAt: number | null;
  last4: string | null;
}

/** Which provider/model/voice serves one function. */
export interface FunctionSetting {
  function: FunctionName;
  /** `local` means the box runs it itself (the STT worker, browser TTS). */
  provider: ProviderName | "local";
  model: string | null;
  voice: string | null;
}

/** Where an `@handle` token sits in a message body (`D-52`). */
export interface MentionSpan {
  userId: UserId;
  start: number;
  length: number;
}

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
  /** Where each mention sits in `body`, so the UI renders the current handle (`D-52`). */
  mentionSpans?: MentionSpan[];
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

// --- governance: polls, actions, tokens, surfaces (FR-53…FR-63) -------------

export type PollKind = "yes_no" | "fixed" | "open";
export type PollChoice = "single" | "multiple";

export interface PollOptionView {
  id: number;
  label: string;
  addedBy: UserId | null;
  votes: number;
  voters: UserId[];
}

export interface PollView {
  id: number;
  conversationId: ConversationId;
  createdBy: UserId;
  kind: PollKind;
  choice: PollChoice;
  question: string;
  closesAt: number;
  closedAt: number | null;
  createdAt: number;
  options: PollOptionView[];
  /** The caller's selected option ids. */
  myVotes: number[];
}

export interface TokenBalanceView {
  userId: UserId;
  balance: number;
  /** UTC day the balance belongs to (`YYYY-MM-DD`). */
  day: string;
}

export interface TokenLedgerEntry {
  id: number;
  delta: number;
  reason: string;
  refType: string | null;
  refId: string | null;
  at: number;
}

export interface FlairView {
  /** The flair the user set for themselves. */
  flair: string | null;
  /** Non-null while an action suppresses it. */
  suppressedUntil: number | null;
  /** Non-null while an action overwrites it for a period. */
  override: string | null;
  /** What the UI shows: override while active, else null while suppressed, else flair. */
  effective: string | null;
}

export interface ActionParameterSpec {
  name: string;
  type: "user" | "conversation" | "text" | "number" | "media" | "voice";
  max?: number;
  default?: unknown;
  kind?: string;
}

export interface ActionDefinition {
  id: number;
  kind: string;
  label: string;
  description: string | null;
  parameters: ActionParameterSpec[];
  defaultCost: number;
  enabled: boolean;
}

export type ActionProposalStatus = "open" | "applied" | "apply_failed" | "cancelled";

export interface ActionProposalView {
  id: number;
  actionId: number;
  kind: string;
  conversationId: ConversationId;
  proposedBy: UserId;
  params: Record<string, unknown>;
  pollId: number | null;
  status: ActionProposalStatus;
  error: string | null;
  createdAt: number;
  executedAt: number | null;
}

export interface PinnedMessageView {
  messageId: MessageId;
  pinnedBy: UserId;
  createdAt: number;
  preview: string;
}

// --- mini-apps (FR-64…FR-74, D-66, D-67) -----------------------------------

export type MiniAppPermission =
  | "members"
  | "stake"
  | "settle"
  | "storage"
  | "state"
  | "attach";

export interface MiniAppPlayers {
  min: number;
  max: number;
}

export interface MiniAppManifest {
  id: string;
  name: string;
  version: string;
  description?: string;
  entry: string;
  icon?: string;
  players: MiniAppPlayers;
  permissions: MiniAppPermission[];
  /** Largest total a single player may stake in one session (default 20, hard cap 50). */
  maxStake?: number;
  /** Largest total payout a settlement may name; 0/absent = at most the pot (default). */
  maxPayout?: number;
}

export interface MiniAppView {
  id: string;
  name: string;
  version: string;
  description: string | null;
  icon: string | null;
  entry: string;
  players: MiniAppPlayers;
  permissions: MiniAppPermission[];
  maxStake: number;
  maxPayout: number;
  enabled: boolean;
  builtin: boolean;
}

export interface GamePlayerView {
  userId: UserId;
  staked: number;
}

export interface GameActionView {
  seq: number;
  userId: UserId;
  type: string;
  payload: unknown;
  at: number;
}

export interface GamePayout {
  userId: UserId;
  amount: number;
}

export type GameSessionStatus = "open" | "settled" | "cancelled" | "abandoned";

export interface GameSessionView {
  id: number;
  appId: string;
  conversationId: ConversationId;
  ownerId: UserId;
  status: GameSessionStatus;
  /** Launch input supplied when the session opened (`input_json`, ≤1 KB, opaque). */
  input: Record<string, unknown> | null;
  players: GamePlayerView[];
  pot: number;
  maxStake: number;
  maxPayout: number;
  stateVersion: number;
  stateBlob: unknown | null;
  /** The caller's own private blob only (never another player's). */
  privateBlob: unknown | null;
  actions: GameActionView[];
  payouts: GamePayout[] | null;
  minted: number;
  createdAt: number;
  settledAt: number | null;
}
