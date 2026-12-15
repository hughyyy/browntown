/**
 * Admin console queries (`FR-52`, `D-44`, `D-49`, `D-54`).
 *
 * Everything here is metadata: users (including deactivated ones and agents),
 * invite rows, conversation counts, the provider/function map. No message body
 * is ever selected (`D-54`), and no secret is ever returned (`D-50`).
 *
 * Every mutation writes one `admin_audit` row inside the same transaction, so a
 * refused or rolled-back change leaves no audit trail and an accepted one cannot
 * be missing from it.
 */
import type { FunctionSetting, ProviderStatus } from "../../shared/types.js";
import { hashInviteCode, inviteUrl, mintInvite } from "../auth/invites.js";
import type { Db } from "../db.js";
import { AppError } from "../errors.js";
import { emitEvent, type EventLogger } from "../observability/events.js";
import { avatarUrl, escapeLike } from "../users/service.js";
import { changeHandleAsAdmin } from "../users/handles.js";
import { appendAudit } from "./audit.js";

export type AdminUserKind = "person" | "agent";

export interface AdminUser {
  id: number;
  handle: string;
  displayName: string;
  avatarUrl: string | null;
  kind: AdminUserKind;
  isAdmin: boolean;
  isActive: boolean;
  createdAt: number;
  lastSeenAt: number | null;
}

export interface AdminUserPatch {
  isAdmin?: boolean;
  isActive?: boolean;
  handle?: string;
}

export interface AdminInvite {
  /** First 12 hex characters of the code hash; the code itself is never stored. */
  id: string;
  createdAt: number;
  expiresAt: number;
  usedByHandle: string | null;
  usedAt: number | null;
  revokedAt: number | null;
  targetedHandle: string | null;
}

export interface AdminConversation {
  id: number;
  kind: string;
  name: string | null;
  postPolicy: string;
  isArchived: boolean;
  createdBy: number;
  createdAt: number;
  memberCount: number;
  messageCount: number;
}

export interface AdminExport {
  exportedAt: number;
  users: AdminUser[];
  invites: AdminInvite[];
  conversations: AdminConversation[];
  providers: ProviderStatus[];
  functions: FunctionSetting[];
}

interface UserRow {
  id: number;
  handle: string;
  display_name: string;
  avatar_key: string | null;
  kind: string;
  is_admin: number;
  is_active: number;
  created_at: number;
  last_seen_at: number | null;
}

interface InviteRow {
  code_hash: string;
  created_at: number;
  expires_at: number;
  used_at: number | null;
  revoked_at: number | null;
  used_by_handle: string | null;
  targeted_handle: string | null;
}

interface ConversationRow {
  id: number;
  kind: string;
  name: string | null;
  post_policy: string;
  is_archived: number;
  created_by: number;
  created_at: number;
  member_count: number;
  message_count: number;
}

/** `users.kind` is the agents migration's column; every account is a person before it. */
function kindExpression(db: Db): string {
  const column = db.get<{ name: string }>(
    `SELECT name FROM pragma_table_info('users') WHERE name = 'kind'`,
  );
  return column === undefined ? `'person'` : `COALESCE(kind, 'person')`;
}

function mapUser(row: UserRow): AdminUser {
  return {
    id: row.id,
    handle: row.handle,
    displayName: row.display_name,
    avatarUrl: row.avatar_key === null ? null : avatarUrl(row.id),
    kind: row.kind === "agent" ? "agent" : "person",
    isAdmin: row.is_admin === 1,
    isActive: row.is_active === 1,
    createdAt: row.created_at,
    lastSeenAt: row.last_seen_at,
  };
}

export interface AdminService {
  listUsers(options: { q?: string; limit?: number }): AdminUser[];
  updateUser(input: {
    actorId: number;
    userId: number;
    patch: AdminUserPatch;
    ip: string | null;
  }): AdminUser;
  /** A targeted invite: redeeming it sets that account's password (`D-22`). */
  mintResetLink(input: {
    actorId: number;
    userId: number;
    ip: string | null;
  }): { url: string; expiresAt: number };
  listInvites(): AdminInvite[];
  revokeInvite(input: { actorId: number; idPrefix: string; ip: string | null }): void;
  buildExport(extra: { providers: ProviderStatus[]; functions: FunctionSetting[] }): AdminExport;
}

export function createAdminService(
  db: Db,
  options: { publicOrigin: string; now?: () => number; logger?: EventLogger },
): AdminService {
  const now = options.now ?? Date.now;
  const logger = options.logger;

  function readUser(id: number): AdminUser | undefined {
    const row = db.get<UserRow>(
      `SELECT id, handle, display_name, avatar_key, ${kindExpression(db)} AS kind,
              is_admin, is_active, created_at, last_seen_at
         FROM users WHERE id = ?`,
      id,
    );
    return row === undefined ? undefined : mapUser(row);
  }

  function requireUserRow(id: number): AdminUser {
    const user = readUser(id);
    if (user === undefined) throw new AppError("not_found", "No such user.", 404);
    return user;
  }

  return {
    listUsers(listOptions: { q?: string; limit?: number }): AdminUser[] {
      const limit = Math.min(Math.max(listOptions.limit ?? 50, 1), 200);
      const term = (listOptions.q ?? "").trim();
      const columns = `id, handle, display_name, avatar_key, ${kindExpression(db)} AS kind,
                       is_admin, is_active, created_at, last_seen_at`;
      if (term === "") {
        return db
          .all<UserRow>(
            `SELECT ${columns} FROM users
              ORDER BY display_name COLLATE NOCASE, id
              LIMIT ?`,
            limit,
          )
          .map(mapUser);
      }
      const needle = `%${escapeLike(term)}%`;
      const prefix = `${escapeLike(term)}%`;
      return db
        .all<UserRow>(
          `SELECT ${columns} FROM users
            WHERE handle LIKE ? ESCAPE '\\' OR display_name LIKE ? ESCAPE '\\'
            ORDER BY CASE
                       WHEN handle LIKE ? ESCAPE '\\' OR display_name LIKE ? ESCAPE '\\'
                       THEN 0 ELSE 1
                     END,
                     display_name COLLATE NOCASE,
                     id
            LIMIT ?`,
          needle,
          needle,
          prefix,
          prefix,
          limit,
        )
        .map(mapUser);
    },

    updateUser(input: {
      actorId: number;
      userId: number;
      patch: AdminUserPatch;
      ip: string | null;
    }): AdminUser {
      const at = now();
      const before = readUser(input.userId);
      if (before === undefined) throw new AppError("not_found", "No such user.", 404);
      const patch = input.patch;

      db.transaction(() => {
        if (patch.isAdmin !== undefined && patch.isAdmin !== before.isAdmin) {
          db.run(`UPDATE users SET is_admin = ? WHERE id = ?`, patch.isAdmin ? 1 : 0, input.userId);
          appendAudit(db, {
            actorId: input.actorId,
            action: patch.isAdmin ? "user.promote" : "user.demote",
            target: `@${before.handle}`,
            detail: JSON.stringify({ isAdmin: patch.isAdmin }),
            ip: input.ip,
            now: at,
          });
        }

        if (patch.isActive !== undefined && patch.isActive !== before.isActive) {
          if (!patch.isActive && input.userId === input.actorId) {
            throw new AppError(
              "cannot_deactivate_self",
              "An admin cannot deactivate their own account.",
              400,
            );
          }
          db.run(`UPDATE users SET is_active = ? WHERE id = ?`, patch.isActive ? 1 : 0, input.userId);
          appendAudit(db, {
            actorId: input.actorId,
            action: patch.isActive ? "user.activate" : "user.deactivate",
            target: `@${before.handle}`,
            detail: JSON.stringify({ isActive: patch.isActive }),
            ip: input.ip,
            now: at,
          });
        }

        if (patch.handle !== undefined) {
          const renamed = changeHandleAsAdmin(db, {
            userId: input.userId,
            handle: patch.handle,
            now: at,
          });
          if (renamed.handle !== before.handle) {
            appendAudit(db, {
              actorId: input.actorId,
              action: "user.handle",
              target: `@${before.handle}`,
              detail: JSON.stringify({ from: before.handle, to: renamed.handle }),
              ip: input.ip,
              now: at,
            });
          }
        }
      });

      const fields = Object.keys(patch);
      if (fields.length > 0) {
        emitEvent(logger, "user.updated", {
          userId: input.userId,
          fields: fields.join(","),
          by: input.actorId,
        });
      }
      if (patch.isAdmin !== undefined && patch.isAdmin !== before.isAdmin) {
        emitEvent(logger, "user.role_changed", {
          userId: input.userId,
          isAdmin: patch.isAdmin,
          by: input.actorId,
        });
      }
      if (patch.isActive === false && before.isActive) {
        emitEvent(logger, "user.deactivated", {
          userId: input.userId,
          by: input.actorId,
        });
      }

      return requireUserRow(input.userId);
    },

    mintResetLink(input: {
      actorId: number;
      userId: number;
      ip: string | null;
    }): { url: string; expiresAt: number } {
      const at = now();
      const target = requireUserRow(input.userId);
      const invite = mintInvite(db, {
        createdBy: input.actorId,
        userId: input.userId,
        now: at,
      });
      appendAudit(db, {
        actorId: input.actorId,
        action: "user.reset_link",
        target: `@${target.handle}`,
        detail: JSON.stringify({ expiresAt: invite.expiresAt }),
        ip: input.ip,
        now: at,
      });
      emitEvent(logger, "invite.created", {
        targeted: true,
        handle: target.handle,
        inviteId: hashInviteCode(invite.code).slice(0, 12),
        by: input.actorId,
        expiresAt: invite.expiresAt,
      });
      return { url: inviteUrl(options.publicOrigin, invite.code), expiresAt: invite.expiresAt };
    },

    listInvites(): AdminInvite[] {
      return db
        .all<InviteRow>(
          `SELECT i.code_hash, i.created_at, i.expires_at, i.used_at, i.revoked_at,
                  used.handle AS used_by_handle, target.handle AS targeted_handle
             FROM invites i
             LEFT JOIN users used ON used.id = i.used_by
             LEFT JOIN users target ON target.id = i.user_id
            ORDER BY i.created_at DESC, i.code_hash`,
        )
        .map((row) => ({
          id: row.code_hash.slice(0, 12),
          createdAt: row.created_at,
          expiresAt: row.expires_at,
          usedByHandle: row.used_by_handle,
          usedAt: row.used_at,
          revokedAt: row.revoked_at,
          targetedHandle: row.targeted_handle,
        }));
    },

    revokeInvite(input: { actorId: number; idPrefix: string; ip: string | null }): void {
      const at = now();
      const matches = db.all<{ code_hash: string; used_at: number | null; revoked_at: number | null }>(
        `SELECT code_hash, used_at, revoked_at FROM invites WHERE substr(code_hash, 1, ?) = ?`,
        input.idPrefix.length,
        input.idPrefix,
      );
      if (matches.length === 0) throw new AppError("not_found", "No such invite.", 404);
      if (matches.some((row) => row.used_at !== null)) {
        throw new AppError("invite_used", "That invite has already been used.", 409);
      }
      if (matches.every((row) => row.revoked_at !== null)) return; // already revoked

      db.transaction(() => {
        db.run(
          `UPDATE invites SET revoked_at = ?
            WHERE substr(code_hash, 1, ?) = ? AND used_at IS NULL AND revoked_at IS NULL`,
          at,
          input.idPrefix.length,
          input.idPrefix,
        );
        appendAudit(db, {
          actorId: input.actorId,
          action: "invite.revoke",
          target: `invite:${input.idPrefix}`,
          detail: null,
          ip: input.ip,
          now: at,
        });
      });
      emitEvent(logger, "invite.revoked", {
        inviteId: input.idPrefix,
        count: matches.length,
        by: input.actorId,
      });
    },

    buildExport(extra: { providers: ProviderStatus[]; functions: FunctionSetting[] }): AdminExport {
      const users = db
        .all<UserRow>(
          `SELECT id, handle, display_name, avatar_key, ${kindExpression(db)} AS kind,
                  is_admin, is_active, created_at, last_seen_at
             FROM users ORDER BY id`,
        )
        .map(mapUser);
      const conversations = db
        .all<ConversationRow>(
          `SELECT c.id, c.kind, c.name, c.post_policy, c.is_archived, c.created_by, c.created_at,
                  (SELECT COUNT(*) FROM conversation_members m WHERE m.conversation_id = c.id) AS member_count,
                  (SELECT COUNT(*) FROM messages msg WHERE msg.conversation_id = c.id) AS message_count
             FROM conversations c
            ORDER BY c.id`,
        )
        .map((row) => ({
          id: row.id,
          kind: row.kind,
          name: row.name,
          postPolicy: row.post_policy,
          isArchived: row.is_archived === 1,
          createdBy: row.created_by,
          createdAt: row.created_at,
          memberCount: row.member_count,
          messageCount: row.message_count,
        }));
      return {
        exportedAt: now(),
        users,
        invites: this.listInvites(),
        conversations,
        providers: extra.providers,
        functions: extra.functions,
      };
    },
  };
}
