/**
 * Conversations: DMs, groups and channels, and the one membership check every
 * other chat module uses (`docs/02-architecture.md` §7, `D-29`, `D-34`).
 *
 * Two rules are load-bearing here:
 * - a conversation the caller may not read is reported as 404, never 403, so a
 *   route cannot confirm that a private conversation exists;
 * - admins get no read exception (`D-30`). `isAdmin` is only consulted for the
 *   admin-only actions the product names: creating/renaming/archiving a channel,
 *   changing its post policy, and deleting any message (messages module).
 *
 * Channels are readable by every active user (`D-03`); their membership row
 * carries unread state and is created on first read (`D-29`), which
 * `openForRead` does.
 */
import type {
  AttachmentKind,
  ConversationKind,
  MembershipRole,
  PostPolicy,
  Presence,
  UserId,
} from "../../shared/types.js";
import type { Db, SqlValue } from "../db.js";
import { AppError } from "../errors.js";
import { emitEvent, type EventLogger } from "../observability/events.js";
import type { Hub } from "../realtime/hub.js";

/**
 * Read access to a conversation, with `?` bound to the viewer id. Shared with
 * the search module so "which conversations may this user read" has one
 * definition. `c` must be the conversations alias.
 */
export const READABLE_CONVERSATION_PREDICATE = `(c.kind = 'channel' OR EXISTS (
        SELECT 1 FROM conversation_members rc
         WHERE rc.conversation_id = c.id AND rc.user_id = ?
      ))`;

export interface ConversationRow {
  id: number;
  kind: ConversationKind;
  name: string | null;
  avatarKey: string | null;
  postPolicy: PostPolicy;
  isArchived: boolean;
  createdBy: UserId;
  createdAt: number;
  dmKey: string | null;
}

export interface MembershipRow {
  conversationId: number;
  userId: UserId;
  role: MembershipRole;
  joinedAt: number;
  lastReadMessageId: number | null;
  mutedUntil: number | null;
}

/** What `assertMember` returns: the conversation, the caller's row, their role. */
export interface ConversationContext {
  conversation: ConversationRow;
  /** Null for a channel the caller has not opened yet. */
  membership: MembershipRow | null;
  isAdmin: boolean;
}

export interface ConversationMemberView {
  id: UserId;
  handle: string;
  displayName: string;
  avatarUrl: string | null;
  role: MembershipRole;
}

/** The other person in a DM, with the presence this process can derive. */
export interface ConversationPeerView {
  id: UserId;
  handle: string;
  displayName: string;
  avatarUrl: string | null;
  presence: Presence;
}

/** Last-message data for the conversation list (`FR-13`); the UI words it. */
export interface ConversationPreviewView {
  id: number;
  authorId: UserId;
  createdAt: number;
  body: string;
  attachmentKinds: AttachmentKind[];
}

export interface ConversationSummaryView {
  id: number;
  kind: ConversationKind;
  /** Notes-to-self: the client hides typing and recording affordances. */
  isSelf: boolean;
  name: string | null;
  /** `/api/conversations/<id>/avatar` when one is set, else null. */
  avatarUrl: string | null;
  postPolicy: PostPolicy;
  isArchived: boolean;
  createdBy: UserId;
  createdAt: number;
  /** True when the caller holds a membership row (channels: opened). */
  joined: boolean;
  role: MembershipRole | null;
  /** Messages from other authors after the caller's read cursor. */
  unreadCount: number;
  /** Unread messages that mention the caller (`D-11`). */
  unreadMentions: number;
  lastMessage: ConversationPreviewView | null;
  lastActivityAt: number;
  members: ConversationMemberView[];
  /** DMs only: the other member. */
  peer: ConversationPeerView | null;
}

export interface CreateGroupInput {
  name: string;
  memberIds: UserId[];
  avatarKey?: string | null;
}

export interface CreateChannelInput {
  name: string;
  postPolicy: PostPolicy;
}

export interface UpdateConversationInput {
  name?: string;
  avatarKey?: string | null;
}

export interface SetMembersInput {
  add?: UserId[];
  remove?: UserId[];
}

export interface LeaveResult {
  kind: ConversationKind;
  /** True when the caller was the last member and the conversation row is gone. */
  deleted: boolean;
}

/** The file cleanup the caller supplies before a conversation is destroyed. */
export interface LeaveCleanup {
  /** Receives every storage key the conversation owned, after the row is deleted. */
  onConversationDeleted?(storageKeys: string[]): Promise<void>;
}

/** Admin metadata: structure only, never message text (`D-54`). */
export interface AdminConversationView {
  id: number;
  kind: ConversationKind;
  name: string | null;
  owner: { id: UserId; handle: string; displayName: string } | null;
  members: { id: UserId; handle: string; displayName: string; role: MembershipRole }[];
  createdAt: number;
  isArchived: boolean;
  postPolicy: PostPolicy;
  /** Product-visible messages; soft-deleted rows are not counted (`D-10`). */
  messageCount: number;
}

/** The key a new conversation avatar replaced, so the caller deletes that file. */
export interface ConversationAvatarUpdate {
  previousKey: string | null;
  conversation: ConversationSummaryView;
}

export interface ConversationService {
  /** The single read-authorization check; throws 404 for anyone who may not read. */
  assertMember(conversationId: number, userId: UserId): ConversationContext;
  /** `assertMember` plus "opening a channel" (`D-29`): creates the member row once. */
  openForRead(conversationId: number, userId: UserId): ConversationContext;
  createGroup(creatorId: UserId, input: CreateGroupInput): ConversationSummaryView;
  /** The caller's notes-to-self conversation, created on first use (`D-36`). */
  ensureSelfConversation(userId: UserId): ConversationSummaryView;
  getOrCreateDm(a: UserId, b: UserId): ConversationSummaryView;
  createChannel(adminId: UserId, input: CreateChannelInput): ConversationSummaryView;
  update(actorId: UserId, conversationId: number, input: UpdateConversationInput): ConversationSummaryView;
  setMembers(actorId: UserId, conversationId: number, input: SetMembersInput): ConversationSummaryView;
  leave(
    userId: UserId,
    conversationId: number,
    cleanup?: LeaveCleanup,
  ): Promise<LeaveResult>;
  setArchived(actorId: UserId, conversationId: number, isArchived: boolean): ConversationSummaryView;
  setPostPolicy(actorId: UserId, conversationId: number, postPolicy: PostPolicy): ConversationSummaryView;
  /** Group owner or channel admin; throws 403/404 before any bytes are stored. */
  assertAvatarWriter(actorId: UserId, conversationId: number): void;
  /** Persists a stored avatar key and reports the key it replaced (`FR-11`, `FR-12`). */
  setAvatar(actorId: UserId, conversationId: number, key: string): ConversationAvatarUpdate;
  /** The stored key for a reader; null when unset; throws 404 for non-members. */
  conversationAvatarKey(conversationId: number, viewerId: UserId): string | null;
  getForUser(userId: UserId, conversationId: number): ConversationSummaryView;
  listForUser(userId: UserId): ConversationSummaryView[];
  /** Channel directory (`FR-30`, `FR-31`); includes channels the caller has not opened. */
  listChannels(userId: UserId, options: { includeArchived: boolean }): ConversationSummaryView[];
  /** Active members, for @-mention resolution and member lists. */
  memberIds(conversationId: number): UserId[];
  /** Admin overview of every group and channel (`D-54`); no message content. */
  listAdminConversations(adminId: UserId): AdminConversationView[];
  /** Exactly one owner afterwards; the target must already be a member. */
  transferOwner(
    adminId: UserId,
    conversationId: number,
    userId: UserId,
  ): AdminConversationView;
}

export interface ConversationServiceOptions {
  db: Db;
  hub: Hub;
  /** Live presence for peers; defaults to the hub's socket count (`away` lost). */
  presenceOf?: (userId: number) => "online" | "away" | "offline";
  now?: () => number;
  /** Structured events (`observability/events.ts`); absent means silent. */
  logger?: EventLogger;
}

interface SummaryRow {
  id: number;
  kind: ConversationKind;
  name: string | null;
  avatar_key: string | null;
  post_policy: PostPolicy;
  is_archived: number;
  created_by: number;
  created_at: number;
  dm_key: string | null;
  actor_role: MembershipRole | null;
}

interface ContextRow {
  id: number;
  kind: ConversationKind;
  name: string | null;
  avatar_key: string | null;
  post_policy: PostPolicy;
  is_archived: number;
  created_by: number;
  created_at: number;
  dm_key: string | null;
  actor_is_admin: number;
  member_role: MembershipRole | null;
}

interface MemberDbRow {
  conversation_id: number;
  user_id: number;
  role: MembershipRole;
  handle: string;
  display_name: string;
  avatar_key: string | null;
}

function forbidden(message: string): AppError {
  return new AppError("forbidden", message, 403);
}

function placeholders(count: number): string {
  return Array.from({ length: count }, () => "?").join(",");
}

function uniqueIds(ids: readonly UserId[] | undefined): UserId[] {
  if (ids === undefined) return [];
  return [...new Set(ids)];
}

/** 1–64 characters, compared by code point so emoji names are not cut in half. */
function cleanName(name: string): string {
  const trimmed = name.trim();
  const length = Array.from(trimmed).length;
  if (length < 1 || length > 64) {
    throw new AppError("validation", "Name must be 1–64 characters", 400);
  }
  return trimmed;
}

/** Accepts a stored media key as-is; rejects traversal and control characters. */
function cleanAvatarKey(key: string | null | undefined): string | null {
  if (key === undefined || key === null) return null;
  if (key.length < 1 || key.length > 200 || key.includes("..") || /[\u0000-\u001f]/.test(key)) {
    throw new AppError("validation", "Invalid avatar key", 400);
  }
  return key;
}

/** AUTH serves account avatars at `/api/users/:id/avatar`; null when unset. */
function accountAvatarUrl(userId: number, key: string | null): string | null {
  return key === null ? null : `/api/users/${userId}/avatar`;
}

/** This plugin serves conversation avatars; the URL is stable across replaces. */
function conversationAvatarUrl(conversationId: number, key: string | null): string | null {
  return key === null ? null : `/api/conversations/${conversationId}/avatar`;
}

function conversationRow(row: ContextRow): ConversationRow {
  return {
    id: row.id,
    kind: row.kind,
    name: row.name,
    avatarKey: row.avatar_key,
    postPolicy: row.post_policy,
    isArchived: row.is_archived === 1,
    createdBy: row.created_by,
    createdAt: row.created_at,
    dmKey: row.dm_key,
  };
}

export function createConversationService(options: ConversationServiceOptions): ConversationService {
  const { db, hub } = options;
  const clock = options.now ?? Date.now;
  const logger = options.logger;
  const presenceOf =
    options.presenceOf ?? ((userId: number) => (hub.isOnline(userId) ? "online" : "offline"));

  function assertActiveUser(userId: UserId, message: string): void {
    const row = db.get<{ ok: number }>(
      `SELECT 1 AS ok FROM users WHERE id = ? AND is_active = 1`,
      userId,
    );
    if (row === undefined) throw new AppError("invalid_member", message, 400);
  }

  function assertAdmin(userId: UserId): void {
    const row = db.get<{ ok: number }>(
      `SELECT 1 AS ok FROM users WHERE id = ? AND is_admin = 1 AND is_active = 1`,
      userId,
    );
    if (row === undefined) throw forbidden("Admin only");
  }

  function readContext(conversationId: number, userId: UserId): ContextRow | undefined {
    return db.get<ContextRow>(
      `SELECT c.id, c.kind, c.name, c.avatar_key, c.post_policy, c.is_archived,
              c.dm_key, c.created_by, c.created_at,
              u.is_admin AS actor_is_admin,
              m.role AS member_role
         FROM conversations c
         JOIN users u ON u.id = ? AND u.is_active = 1
         LEFT JOIN conversation_members m
                ON m.conversation_id = c.id AND m.user_id = u.id
        WHERE c.id = ? AND ${READABLE_CONVERSATION_PREDICATE}`,
      userId,
      conversationId,
      userId,
    );
  }

  function assertMember(conversationId: number, userId: UserId): ConversationContext {
    const row = readContext(conversationId, userId);
    if (row === undefined) throw new AppError("not_found", "Not found", 404);
    return {
      conversation: conversationRow(row),
      membership: row.member_role === null ? null : readMembership(conversationId, userId),
      isAdmin: row.actor_is_admin === 1,
    };
  }

  function readMembership(conversationId: number, userId: UserId): MembershipRow | null {
    const row = db.get<{
      conversation_id: number;
      user_id: number;
      role: MembershipRole;
      joined_at: number;
      last_read_message_id: number | null;
      muted_until: number | null;
    }>(
      `SELECT conversation_id, user_id, role, joined_at, last_read_message_id, muted_until
         FROM conversation_members
        WHERE conversation_id = ? AND user_id = ?`,
      conversationId,
      userId,
    );
    if (row === undefined) return null;
    return {
      conversationId: row.conversation_id,
      userId: row.user_id,
      role: row.role,
      joinedAt: row.joined_at,
      lastReadMessageId: row.last_read_message_id,
      mutedUntil: row.muted_until,
    };
  }

  function openForRead(conversationId: number, userId: UserId): ConversationContext {
    const context = assertMember(conversationId, userId);
    if (context.conversation.kind !== "channel" || context.membership !== null) return context;
    db.run(
      `INSERT OR IGNORE INTO conversation_members
         (conversation_id, user_id, role, joined_at, last_read_message_id)
       VALUES (?, ?, 'member', ?, (SELECT MAX(id) FROM messages WHERE conversation_id = ?))`,
      conversationId,
      userId,
      clock(),
      conversationId,
    );
    return assertMember(conversationId, userId);
  }

  function memberIds(conversationId: number): UserId[] {
    return db
      .all<{ user_id: number }>(
        `SELECT cm.user_id
           FROM conversation_members cm
           JOIN users u ON u.id = cm.user_id AND u.is_active = 1
          WHERE cm.conversation_id = ?
          ORDER BY cm.joined_at, cm.user_id`,
        conversationId,
      )
      .map((row) => row.user_id);
  }

  /** Builds the views for a set of conversations in a fixed number of queries. */
  function summariesFor(userId: UserId, rows: SummaryRow[]): ConversationSummaryView[] {
    if (rows.length === 0) return [];
    const ids = rows.map((row) => row.id);
    const ph = placeholders(ids.length);

    const lastMessageRows = db.all<{
      id: number;
      conversation_id: number;
      author_id: number;
      created_at: number;
      body: string;
    }>(
      `SELECT m.id, m.conversation_id, m.author_id, m.created_at, m.body
         FROM messages m
        WHERE m.deleted_at IS NULL
          AND m.conversation_id IN (${ph})
          AND m.id = (
                SELECT MAX(m2.id) FROM messages m2
                 WHERE m2.conversation_id = m.conversation_id AND m2.deleted_at IS NULL
              )`,
      ...ids,
    );
    const lastMessageIds = lastMessageRows.map((row) => row.id);
    const attachmentKinds = new Map<number, AttachmentKind[]>();
    if (lastMessageIds.length > 0) {
      const attachmentPh = placeholders(lastMessageIds.length);
      const attachmentRows = db.all<{ message_id: number; kind: AttachmentKind }>(
        `SELECT message_id, kind
           FROM attachments
          WHERE message_id IN (${attachmentPh})
          ORDER BY id`,
        ...lastMessageIds,
      );
      for (const row of attachmentRows) {
        const kinds = attachmentKinds.get(row.message_id) ?? [];
        kinds.push(row.kind);
        attachmentKinds.set(row.message_id, kinds);
      }
    }

    const unread = new Map(
      db
        .all<{ conversation_id: number; count: number }>(
          `SELECT m.conversation_id, COUNT(*) AS count
             FROM messages m
             JOIN conversation_members cm
               ON cm.conversation_id = m.conversation_id AND cm.user_id = ?
            WHERE m.conversation_id IN (${ph})
              AND m.deleted_at IS NULL
              AND m.author_id <> ?
              AND m.id > COALESCE(cm.last_read_message_id, 0)
            GROUP BY m.conversation_id`,
          userId,
          ...ids,
          userId,
        )
        .map((row) => [row.conversation_id, row.count]),
    );

    const unreadMentions = new Map(
      db
        .all<{ conversation_id: number; count: number }>(
          `SELECT m.conversation_id, COUNT(*) AS count
             FROM message_mentions mm
             JOIN messages m ON m.id = mm.message_id
             JOIN conversation_members cm
               ON cm.conversation_id = m.conversation_id AND cm.user_id = mm.user_id
            WHERE mm.user_id = ?
              AND m.conversation_id IN (${ph})
              AND m.deleted_at IS NULL
              AND m.author_id <> ?
              AND m.id > COALESCE(cm.last_read_message_id, 0)
            GROUP BY m.conversation_id`,
          userId,
          ...ids,
          userId,
        )
        .map((row) => [row.conversation_id, row.count]),
    );

    const membersByConversation = new Map<number, ConversationMemberView[]>();
    for (const row of db.all<MemberDbRow>(
      `SELECT cm.conversation_id, cm.user_id, cm.role,
              u.handle, u.display_name, u.avatar_key
         FROM conversation_members cm
         JOIN users u ON u.id = cm.user_id
        WHERE cm.conversation_id IN (${ph}) AND u.is_active = 1
        ORDER BY u.display_name COLLATE NOCASE, u.id`,
      ...ids,
    )) {
      const members = membersByConversation.get(row.conversation_id) ?? [];
      members.push({
        id: row.user_id,
        handle: row.handle,
        displayName: row.display_name,
        avatarUrl: accountAvatarUrl(row.user_id, row.avatar_key),
        role: row.role,
      });
      membersByConversation.set(row.conversation_id, members);
    }

    const dmIds = rows.filter((row) => row.kind === "dm").map((row) => row.id);
    const peers = new Map<number, ConversationPeerView>();
    if (dmIds.length > 0) {
      const dmPh = placeholders(dmIds.length);
      const peerRows = db.all<{
        conversation_id: number;
        user_id: number;
        handle: string;
        display_name: string;
        avatar_key: string | null;
      }>(
        `SELECT cm.conversation_id, cm.user_id,
                u.handle, u.display_name, u.avatar_key
           FROM conversation_members cm
           JOIN users u ON u.id = cm.user_id
          WHERE cm.conversation_id IN (${dmPh}) AND cm.user_id <> ?
          ORDER BY cm.conversation_id, u.id`,
        ...dmIds,
        userId,
      );
      for (const row of peerRows) {
        if (peers.has(row.conversation_id)) continue;
        peers.set(row.conversation_id, {
          id: row.user_id,
          handle: row.handle,
          displayName: row.display_name,
          avatarUrl: accountAvatarUrl(row.user_id, row.avatar_key),
          presence: presenceOf(row.user_id),
        });
      }
    }

    // Notes-to-self: the "peer" is the owner, so the client can show a profile
    // header without a second lookup.
    for (const row of rows) {
      if (row.kind !== "self") continue;
      const owner = membersByConversation.get(row.id)?.find((member) => member.id === userId);
      if (owner === undefined) continue;
      peers.set(row.id, {
        id: owner.id,
        handle: owner.handle,
        displayName: owner.displayName,
        avatarUrl: owner.avatarUrl,
        presence: hub.isOnline(owner.id) ? "online" : "offline",
      });
    }

    const lastMessages = new Map(lastMessageRows.map((row) => [row.conversation_id, row]));
    return rows.map((row) => {
      const lastMessage = lastMessages.get(row.id);
      const preview: ConversationPreviewView | null =
        lastMessage === undefined
          ? null
          : {
              id: lastMessage.id,
              authorId: lastMessage.author_id,
              createdAt: lastMessage.created_at,
              body: lastMessage.body,
              attachmentKinds: attachmentKinds.get(lastMessage.id) ?? [],
            };
      return {
        id: row.id,
        kind: row.kind,
        isSelf: row.kind === "self",
        name: row.name,
        avatarUrl: conversationAvatarUrl(row.id, row.avatar_key),
        postPolicy: row.post_policy,
        isArchived: row.is_archived === 1,
        createdBy: row.created_by,
        createdAt: row.created_at,
        joined: row.actor_role !== null,
        role: row.actor_role,
        unreadCount: unread.get(row.id) ?? 0,
        unreadMentions: unreadMentions.get(row.id) ?? 0,
        lastMessage: preview,
        lastActivityAt: preview?.createdAt ?? row.created_at,
        members: membersByConversation.get(row.id) ?? [],
        peer: peers.get(row.id) ?? null,
      };
    });
  }

  function getForUser(userId: UserId, conversationId: number): ConversationSummaryView {
    const context = assertMember(conversationId, userId);
    const row: SummaryRow = {
      id: context.conversation.id,
      kind: context.conversation.kind,
      name: context.conversation.name,
      avatar_key: context.conversation.avatarKey,
      post_policy: context.conversation.postPolicy,
      is_archived: context.conversation.isArchived ? 1 : 0,
      created_by: context.conversation.createdBy,
      created_at: context.conversation.createdAt,
      dm_key: context.conversation.dmKey,
      actor_role: context.membership?.role ?? null,
    };
    const [summary] = summariesFor(userId, [row]);
    if (summary === undefined) throw new AppError("not_found", "Not found", 404);
    return summary;
  }

  function listForUser(userId: UserId): ConversationSummaryView[] {
    // The notes-to-self entry always exists, so the list can pin it first.
    selfConversationId(userId);
    const rows = db.all<SummaryRow>(
      `SELECT c.id, c.kind, c.name, c.avatar_key, c.post_policy, c.is_archived,
              c.created_by, c.created_at, c.dm_key, cm.role AS actor_role
         FROM conversations c
         JOIN conversation_members cm
           ON cm.conversation_id = c.id AND cm.user_id = ?
         JOIN users u ON u.id = ? AND u.is_active = 1`,
      userId,
      userId,
    );
    return summariesFor(userId, rows).sort(
      (a, b) =>
        (a.isSelf ? 0 : 1) - (b.isSelf ? 0 : 1) ||
        b.lastActivityAt - a.lastActivityAt ||
        b.id - a.id,
    );
  }

  function listChannels(
    userId: UserId,
    listOptions: { includeArchived: boolean },
  ): ConversationSummaryView[] {
    const archivedFilter = listOptions.includeArchived ? "" : "AND c.is_archived = 0";
    const rows = db.all<SummaryRow>(
      `SELECT c.id, c.kind, c.name, c.avatar_key, c.post_policy, c.is_archived,
              c.created_by, c.created_at, c.dm_key, cm.role AS actor_role
         FROM conversations c
         JOIN users u ON u.id = ? AND u.is_active = 1
         LEFT JOIN conversation_members cm
                ON cm.conversation_id = c.id AND cm.user_id = u.id
        WHERE c.kind = 'channel' ${archivedFilter}
        ORDER BY c.name COLLATE NOCASE, c.id`,
      userId,
    );
    // summariesFor preserves row order, so the directory stays alphabetical.
    return summariesFor(userId, rows);
  }

  function selfConversationId(userId: UserId): number {
    assertActiveUser(userId, "Unknown user");
    const createdAt = clock();
    return db.transaction(() => {
      // The partial unique index on `(created_by) WHERE kind = 'self'` makes the
      // duplicate a no-op even when two requests race.
      db.run(
        `INSERT OR IGNORE INTO conversations
           (kind, name, avatar_key, post_policy, is_archived, dm_key, created_by, created_at)
         VALUES ('self', NULL, NULL, 'everyone', 0, NULL, ?, ?)`,
        userId,
        createdAt,
      );
      const row = db.get<{ id: number }>(
        `SELECT id FROM conversations WHERE kind = 'self' AND created_by = ?`,
        userId,
      );
      if (row === undefined) {
        throw new AppError("internal", "Notes-to-self conversation could not be created", 500);
      }
      db.run(
        `INSERT OR IGNORE INTO conversation_members
           (conversation_id, user_id, role, joined_at)
         VALUES (?, ?, 'owner', ?)`,
        row.id,
        userId,
        createdAt,
      );
      return row.id;
    });
  }

  function ensureSelfConversation(userId: UserId): ConversationSummaryView {
    return getForUser(userId, selfConversationId(userId));
  }

  function createGroup(creatorId: UserId, input: CreateGroupInput): ConversationSummaryView {
    assertActiveUser(creatorId, "Unknown creator");
    const name = cleanName(input.name);
    const key = cleanAvatarKey(input.avatarKey);
    const members = uniqueIds(input.memberIds).filter((id) => id !== creatorId);
    for (const userId of members) assertActiveUser(userId, "Unknown member");

    const createdAt = clock();
    const conversationId = db.transaction(() => {
      const inserted = db.run(
        `INSERT INTO conversations
           (kind, name, avatar_key, post_policy, is_archived, dm_key, created_by, created_at)
         VALUES ('group', ?, ?, 'everyone', 0, NULL, ?, ?)`,
        name,
        key,
        creatorId,
        createdAt,
      );
      const id = Number(inserted.lastInsertRowid);
      db.run(
        `INSERT INTO conversation_members (conversation_id, user_id, role, joined_at)
         VALUES (?, ?, 'owner', ?)`,
        id,
        creatorId,
        createdAt,
      );
      for (const userId of members) {
        db.run(
          `INSERT INTO conversation_members
             (conversation_id, user_id, role, joined_at, last_read_message_id)
           VALUES (?, ?, 'member', ?, (SELECT MAX(id) FROM messages WHERE conversation_id = ?))`,
          id,
          userId,
          createdAt,
          id,
        );
      }
      return id;
    });
    emitEvent(logger, "conversation.created", {
      conversationId,
      kind: "group",
      createdBy: creatorId,
      members: members.length + 1,
    });
    return getForUser(creatorId, conversationId);
  }

  function ensureDmMembers(conversationId: number, a: UserId, b: UserId, joinedAt: number): void {
    for (const userId of [a, b]) {
      db.run(
        `INSERT OR IGNORE INTO conversation_members (conversation_id, user_id, role, joined_at)
         VALUES (?, ?, 'member', ?)`,
        conversationId,
        userId,
        joinedAt,
      );
    }
  }

  function getOrCreateDm(a: UserId, b: UserId): ConversationSummaryView {
    if (a === b) throw new AppError("invalid_member", "A DM needs two different users", 400);
    assertActiveUser(a, "Unknown member");
    assertActiveUser(b, "Unknown member");
    const dmKey = `${Math.min(a, b)}:${Math.max(a, b)}`;

    const result = db.transaction(() => {
      const existing = db.get<{ id: number }>(
        `SELECT id FROM conversations WHERE dm_key = ?`,
        dmKey,
      );
      if (existing !== undefined) {
        ensureDmMembers(existing.id, a, b, clock());
        return { id: existing.id, created: false };
      }
      try {
        const inserted = db.run(
          `INSERT INTO conversations
             (kind, name, avatar_key, post_policy, is_archived, dm_key, created_by, created_at)
           VALUES ('dm', NULL, NULL, 'everyone', 0, ?, ?, ?)`,
          dmKey,
          a,
          clock(),
        );
        const id = Number(inserted.lastInsertRowid);
        ensureDmMembers(id, a, b, clock());
        return { id, created: true };
      } catch (error) {
        // Another writer won the unique constraint: adopt its row. This is the
        // only place a constraint error is expected, and SQLite leaves the
        // transaction usable for the follow-up read.
        if (!isUniqueViolation(error)) throw error;
        const raced = db.get<{ id: number }>(
          `SELECT id FROM conversations WHERE dm_key = ?`,
          dmKey,
        );
        if (raced === undefined) throw error;
        ensureDmMembers(raced.id, a, b, clock());
        return { id: raced.id, created: false };
      }
    });
    if (result.created) {
      emitEvent(logger, "conversation.created", {
        conversationId: result.id,
        kind: "dm",
        createdBy: a,
      });
    }
    return getForUser(a, result.id);
  }

  function createChannel(adminId: UserId, input: CreateChannelInput): ConversationSummaryView {
    assertAdmin(adminId);
    const name = cleanName(input.name);
    const createdAt = clock();
    const conversationId = db.transaction(() => {
      const inserted = db.run(
        `INSERT INTO conversations
           (kind, name, avatar_key, post_policy, is_archived, dm_key, created_by, created_at)
         VALUES ('channel', ?, NULL, ?, 0, NULL, ?, ?)`,
        name,
        input.postPolicy,
        adminId,
        createdAt,
      );
      const id = Number(inserted.lastInsertRowid);
      db.run(
        `INSERT INTO conversation_members (conversation_id, user_id, role, joined_at)
         VALUES (?, ?, 'owner', ?)`,
        id,
        adminId,
        createdAt,
      );
      return id;
    });
    emitEvent(logger, "conversation.created", {
      conversationId,
      kind: "channel",
      createdBy: adminId,
      postPolicy: input.postPolicy,
    });
    return getForUser(adminId, conversationId);
  }

  function update(
    actorId: UserId,
    conversationId: number,
    input: UpdateConversationInput,
  ): ConversationSummaryView {
    const context = assertMember(conversationId, actorId);
    const { kind } = context.conversation;
    if (input.name === undefined && input.avatarKey === undefined) {
      throw new AppError("validation", "No change requested", 400);
    }
    if (kind === "self") {
      throw new AppError("not_supported", "Notes to self has no name or avatar", 400);
    }
    if (kind === "dm") throw forbidden("A DM cannot be renamed");
    if (kind === "group" && context.membership?.role !== "owner") {
      throw forbidden("Only a group owner can change the group");
    }
    if (kind === "channel" && !context.isAdmin) {
      throw forbidden("Only an admin can change a channel");
    }

    const sets: string[] = [];
    const params: SqlValue[] = [];
    if (input.name !== undefined) {
      sets.push("name = ?");
      params.push(cleanName(input.name));
    }
    if (input.avatarKey !== undefined) {
      sets.push("avatar_key = ?");
      params.push(cleanAvatarKey(input.avatarKey));
    }
    if (sets.length > 0) {
      db.run(`UPDATE conversations SET ${sets.join(", ")} WHERE id = ?`, ...params, conversationId);
    }
    return getForUser(actorId, conversationId);
  }

  function setMembers(
    actorId: UserId,
    conversationId: number,
    input: SetMembersInput,
  ): ConversationSummaryView {
    const context = assertMember(conversationId, actorId);
    if (context.conversation.kind === "self") {
      throw new AppError("not_supported", "Notes to self has no membership to change", 400);
    }
    if (context.conversation.kind !== "group") {
      throw forbidden("Membership is only managed for groups");
    }

    const add = uniqueIds(input.add);
    const remove = uniqueIds(input.remove);
    if (add.length === 0 && remove.length === 0) {
      throw new AppError("validation", "No change requested", 400);
    }
    if (remove.includes(actorId)) {
      throw new AppError("conflict", "Use leave to remove yourself", 409);
    }
    if (add.some((id) => remove.includes(id))) {
      throw new AppError("conflict", "A user cannot be added and removed at once", 409);
    }
    // Adding is open to every member; taking someone out is the owner's alone.
    // A site admin who is a member gets no exception (`D-53`); an admin who is
    // not a member never reaches here (`assertMember`, `D-30`).
    if (remove.length > 0 && context.membership?.role !== "owner") {
      throw forbidden("Only the group owner can remove members");
    }

    const current = new Map(
      db
        .all<{ user_id: number; role: MembershipRole }>(
          `SELECT user_id, role FROM conversation_members WHERE conversation_id = ?`,
          conversationId,
        )
        .map((row) => [row.user_id, row.role]),
    );
    for (const userId of add) {
      if (current.has(userId)) throw new AppError("invalid_member", "Already a member", 400);
      assertActiveUser(userId, "Unknown member");
    }
    for (const userId of remove) {
      if (!current.has(userId)) throw new AppError("invalid_member", "Not a member", 400);
    }

    const createdAt = clock();
    db.transaction(() => {
      for (const userId of remove) {
        db.run(
          `DELETE FROM conversation_members WHERE conversation_id = ? AND user_id = ?`,
          conversationId,
          userId,
        );
      }
      for (const userId of add) {
        db.run(
          `INSERT INTO conversation_members
             (conversation_id, user_id, role, joined_at, last_read_message_id)
           VALUES (?, ?, 'member', ?, (SELECT MAX(id) FROM messages WHERE conversation_id = ?))`,
          conversationId,
          userId,
          createdAt,
          conversationId,
        );
      }
    });
    // `D-34`: removal takes effect immediately; the hub closes every socket the
    // removed user holds so no subscription survives the next frame.
    for (const userId of remove) hub.dropUser(userId);
    for (const userId of add) {
      emitEvent(logger, "conversation.member_added", {
        conversationId,
        userId,
        by: actorId,
      });
    }
    for (const userId of remove) {
      emitEvent(logger, "conversation.member_removed", {
        conversationId,
        userId,
        by: actorId,
      });
    }

    return getForUser(actorId, conversationId);
  }

  /**
   * `D-53`: any member may leave, owner included, and the last member's exit
   * destroys the group. The row delete cascades messages, members, reactions and
   * attachments; the stored files are handed to `cleanup` afterwards, because a
   * failed unlink must not resurrect a half-deleted conversation.
   */
  async function leave(
    userId: UserId,
    conversationId: number,
    cleanup?: LeaveCleanup,
  ): Promise<LeaveResult> {
    const context = assertMember(conversationId, userId);
    const { kind } = context.conversation;
    if (kind === "self") {
      throw new AppError("not_supported", "Notes to self cannot be left", 400);
    }
    if (kind === "dm") {
      throw new AppError("cannot_leave_dm", "A DM cannot be left", 400);
    }

    if (kind === "group") {
      const members = db.get<{ count: number }>(
        `SELECT COUNT(*) AS count FROM conversation_members WHERE conversation_id = ?`,
        conversationId,
      );
      if ((members?.count ?? 0) <= 1) {
        const storageKeys = db
          .all<{ storage_key: string }>(
            `SELECT a.storage_key
               FROM attachments a
               JOIN messages m ON m.id = a.message_id
              WHERE m.conversation_id = ?`,
            conversationId,
          )
          .map((row) => row.storage_key);
        if (context.conversation.avatarKey !== null) {
          storageKeys.push(context.conversation.avatarKey);
        }
        db.run(`DELETE FROM conversations WHERE id = ?`, conversationId);
        await cleanup?.onConversationDeleted?.(storageKeys);
        hub.dropUser(userId);
        emitEvent(logger, "conversation.deleted_empty", { conversationId, kind, lastMember: userId });
        emitEvent(logger, "conversation.left", { conversationId, kind, userId, deleted: true });
        return { kind, deleted: true };
      }
    }

    db.run(
      `DELETE FROM conversation_members WHERE conversation_id = ? AND user_id = ?`,
      conversationId,
      userId,
    );
    // Channels stay readable to every user (`D-03`), so leaving only resets the
    // member's unread cursor; dropping the socket would be wrong there.
    if (kind === "group") hub.dropUser(userId);
    emitEvent(logger, "conversation.left", { conversationId, kind, userId, deleted: false });
    return { kind, deleted: false };
  }

  function adminConversationViews(
    rows: { id: number; kind: ConversationKind; name: string | null; post_policy: PostPolicy; is_archived: number; created_at: number }[],
  ): AdminConversationView[] {
    if (rows.length === 0) return [];
    const ids = rows.map((row) => row.id);
    const ph = placeholders(ids.length);

    const members = new Map<number, AdminConversationView["members"]>();
    const owners = new Map<number, { id: UserId; handle: string; displayName: string }>();
    for (const row of db.all<{
      conversation_id: number;
      user_id: number;
      role: MembershipRole;
      handle: string;
      display_name: string;
    }>(
      `SELECT cm.conversation_id, cm.user_id, cm.role, u.handle, u.display_name
         FROM conversation_members cm
         JOIN users u ON u.id = cm.user_id
        WHERE cm.conversation_id IN (${ph})
        ORDER BY cm.conversation_id, u.display_name COLLATE NOCASE, u.id`,
      ...ids,
    )) {
      const list = members.get(row.conversation_id) ?? [];
      list.push({
        id: row.user_id,
        handle: row.handle,
        displayName: row.display_name,
        role: row.role,
      });
      members.set(row.conversation_id, list);
      if (row.role === "owner") {
        const current = owners.get(row.conversation_id);
        // Legacy rows with more than one owner still answer deterministically.
        if (current === undefined || row.user_id < current.id) {
          owners.set(row.conversation_id, {
            id: row.user_id,
            handle: row.handle,
            displayName: row.display_name,
          });
        }
      }
    }

    const counts = new Map(
      db
        .all<{ conversation_id: number; count: number }>(
          `SELECT conversation_id, COUNT(*) AS count
             FROM messages
            WHERE deleted_at IS NULL AND conversation_id IN (${ph})
            GROUP BY conversation_id`,
          ...ids,
        )
        .map((row) => [row.conversation_id, row.count]),
    );

    return rows.map((row) => ({
      id: row.id,
      kind: row.kind,
      name: row.name,
      owner: owners.get(row.id) ?? null,
      members: members.get(row.id) ?? [],
      createdAt: row.created_at,
      isArchived: row.is_archived === 1,
      postPolicy: row.post_policy,
      messageCount: counts.get(row.id) ?? 0,
    }));
  }

  function listAdminConversations(adminId: UserId): AdminConversationView[] {
    assertAdmin(adminId);
    return adminConversationViews(
      db.all(
        `SELECT id, kind, name, post_policy, is_archived, created_at
           FROM conversations
          WHERE kind IN ('group', 'channel')
          ORDER BY kind, name COLLATE NOCASE, id`,
      ),
    );
  }

  function getAdminConversation(adminId: UserId, conversationId: number): AdminConversationView {
    assertAdmin(adminId);
    const row = db.get<{
      id: number;
      kind: ConversationKind;
      name: string | null;
      post_policy: PostPolicy;
      is_archived: number;
      created_at: number;
    }>(
      `SELECT id, kind, name, post_policy, is_archived, created_at
         FROM conversations
        WHERE id = ? AND kind IN ('group', 'channel')`,
      conversationId,
    );
    if (row === undefined) throw new AppError("not_found", "Not found", 404);
    const [view] = adminConversationViews([row]);
    if (view === undefined) throw new AppError("not_found", "Not found", 404);
    return view;
  }

  function transferOwner(
    adminId: UserId,
    conversationId: number,
    userId: UserId,
  ): AdminConversationView {
    assertAdmin(adminId);
    const conversation = db.get<{ kind: ConversationKind }>(
      `SELECT kind FROM conversations WHERE id = ?`,
      conversationId,
    );
    if (conversation === undefined) throw new AppError("not_found", "Not found", 404);
    if (conversation.kind === "dm" || conversation.kind === "self") {
      throw new AppError("not_supported", "Ownership applies to groups and channels", 400);
    }
    const member = db.get<{ ok: number }>(
      `SELECT 1 AS ok FROM conversation_members
        WHERE conversation_id = ? AND user_id = ?`,
      conversationId,
      userId,
    );
    if (member === undefined) throw new AppError("invalid_member", "Not a member", 400);

    db.transaction(() => {
      db.run(
        `UPDATE conversation_members SET role = 'member' WHERE conversation_id = ?`,
        conversationId,
      );
      db.run(
        `UPDATE conversation_members SET role = 'owner'
          WHERE conversation_id = ? AND user_id = ?`,
        conversationId,
        userId,
      );
    });
    emitEvent(logger, "conversation.owner_transferred", {
      conversationId,
      kind: conversation.kind,
      userId,
      by: adminId,
    });
    return getAdminConversation(adminId, conversationId);
  }

  function setArchived(
    actorId: UserId,
    conversationId: number,
    isArchived: boolean,
  ): ConversationSummaryView {
    const context = assertMember(conversationId, actorId);
    if (context.conversation.kind !== "channel") {
      throw forbidden("Only channels are archived");
    }
    if (!context.isAdmin) throw forbidden("Only an admin can archive a channel");
    db.run(
      `UPDATE conversations SET is_archived = ? WHERE id = ?`,
      isArchived ? 1 : 0,
      conversationId,
    );
    return getForUser(actorId, conversationId);
  }

  function assertCanSetAvatar(context: ConversationContext): void {
    const { kind } = context.conversation;
    if (kind === "self") {
      throw new AppError("not_supported", "Notes to self has no avatar", 400);
    }
    if (kind === "dm") throw forbidden("A DM has no avatar");
    if (kind === "group" && context.membership?.role !== "owner") {
      throw forbidden("Only a group owner can change the avatar");
    }
    if (kind === "channel" && !context.isAdmin) {
      throw forbidden("Only an admin can change a channel avatar");
    }
  }

  function assertAvatarWriter(actorId: UserId, conversationId: number): void {
    assertCanSetAvatar(assertMember(conversationId, actorId));
  }

  function setAvatar(
    actorId: UserId,
    conversationId: number,
    key: string,
  ): ConversationAvatarUpdate {
    const context = assertMember(conversationId, actorId);
    assertCanSetAvatar(context);
    const storedKey = cleanAvatarKey(key);
    if (storedKey === null) throw new AppError("validation", "Invalid avatar key", 400);
    db.run(
      `UPDATE conversations SET avatar_key = ? WHERE id = ?`,
      storedKey,
      conversationId,
    );
    return {
      previousKey: context.conversation.avatarKey,
      conversation: getForUser(actorId, conversationId),
    };
  }

  function conversationAvatarKey(conversationId: number, viewerId: UserId): string | null {
    return assertMember(conversationId, viewerId).conversation.avatarKey;
  }

  function setPostPolicy(
    actorId: UserId,
    conversationId: number,
    postPolicy: PostPolicy,
  ): ConversationSummaryView {
    const context = assertMember(conversationId, actorId);
    if (context.conversation.kind !== "channel") {
      throw forbidden("Posting policy is a channel setting");
    }
    if (!context.isAdmin) throw forbidden("Only an admin can change post rights");
    db.run(
      `UPDATE conversations SET post_policy = ? WHERE id = ?`,
      postPolicy,
      conversationId,
    );
    return getForUser(actorId, conversationId);
  }

  return {
    assertMember,
    openForRead,
    createGroup,
    ensureSelfConversation,
    getOrCreateDm,
    createChannel,
    update,
    setMembers,
    leave,
    setArchived,
    setPostPolicy,
    assertAvatarWriter,
    setAvatar,
    conversationAvatarKey,
    getForUser,
    listForUser,
    listChannels,
    memberIds,
    listAdminConversations,
    transferOwner,
  };
}

function isUniqueViolation(error: unknown): boolean {
  if (!(error instanceof Error) || !("code" in error)) return false;
  return typeof error.code === "string" && error.code.startsWith("SQLITE_CONSTRAINT");
}
