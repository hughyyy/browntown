/**
 * Users and profiles (`FR-1`, `FR-4`, `FR-6`, `FR-7`, `FR-8`).
 *
 * Rows are mapped to the shared `User` plus the per-account preferences the
 * `users` table carries (`D-06`, `D-31`). Every rule about handles, display
 * names, status text and theme ids lives here, so the CLI, the invite path and
 * the HTTP routes cannot drift apart.
 */
import type { FastifyInstance } from "fastify";
import type {
  Presence,
  PublicUser,
  ThemeMode,
  TranscriptMode,
  User,
  UserPreferences,
} from "../../shared/types.js";
import type { Db, SqlValue } from "../db.js";
import { AppError } from "../errors.js";

export const HANDLE_MIN_LENGTH = 3;
export const HANDLE_MAX_LENGTH = 32;
export const HANDLE_PATTERN = /^[a-z0-9_]{3,32}$/;
export const DISPLAY_NAME_MAX_LENGTH = 32;
export const STATUS_TEXT_MAX_LENGTH = 140;
export const DIRECTORY_RESULT_LIMIT = 20;

const THEME_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;

export type AccountKind = "person" | "agent";

/** A stored user plus the fields the shared `User` does not carry. */
export interface Account extends User {
  /** `agent` rows are provisioned by admins and never log in (`D-41`). */
  kind: AccountKind;
  preferences: UserPreferences;
  /** NULL until the first-run profile step is finished (`FR-42`). */
  onboardedAt: number | null;
  /** When the user last changed their own handle (`FR-43`); NULL if never. */
  handleChangedAt: number | null;
}

/** What `PATCH /me` may change; absent means "leave it alone". */
export interface ProfilePatch {
  displayName?: string;
  statusText?: string | null;
  theme?: string | null;
  themeMode?: ThemeMode;
  transcriptMode?: TranscriptMode;
}

/** The signed-in user's own profile: everything public plus admin and prefs. */
export interface MeProfile extends PublicUser {
  isAdmin: boolean;
  createdAt: number;
  preferences: UserPreferences;
  /** True until `POST /me/onboarded` has run for this account (`FR-42`). */
  needsProfile: boolean;
}

interface UserRow {
  id: number;
  kind: AccountKind;
  handle: string;
  display_name: string;
  password_hash: string;
  avatar_key: string | null;
  status_text: string | null;
  theme: string | null;
  theme_mode: ThemeMode;
  transcript_mode: TranscriptMode;
  is_admin: number;
  is_active: number;
  created_at: number;
  last_seen_at: number | null;
  onboarded_at: number | null;
  handle_changed_at: number | null;
}

function mapAccount(row: UserRow): Account {
  return {
    id: row.id,
    kind: row.kind,
    handle: row.handle,
    displayName: row.display_name,
    passwordHash: row.password_hash,
    avatarKey: row.avatar_key,
    statusText: row.status_text,
    isAdmin: row.is_admin === 1,
    isActive: row.is_active === 1,
    createdAt: row.created_at,
    lastSeenAt: row.last_seen_at,
    onboardedAt: row.onboarded_at,
    handleChangedAt: row.handle_changed_at,
    preferences: {
      theme: row.theme ?? "",
      themeMode: row.theme_mode,
      transcriptMode: row.transcript_mode,
    },
  };
}

export function avatarUrl(userId: number): string {
  return `/api/users/${userId}/avatar`;
}

/** Trims and lowercases; a typed leading `@` is part of how people say it. */
export function normalizeHandle(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  return trimmed.startsWith("@") ? trimmed.slice(1) : trimmed;
}

export function handleProblem(handle: string): string | null {
  if (!HANDLE_PATTERN.test(handle)) {
    return `Handles are ${HANDLE_MIN_LENGTH}–${HANDLE_MAX_LENGTH} characters: lowercase letters, digits or underscores.`;
  }
  return null;
}

export function displayNameProblem(displayName: string): string | null {
  if (displayName.length === 0) return "A display name is required.";
  if (displayName.length > DISPLAY_NAME_MAX_LENGTH) {
    return `Display names can be at most ${DISPLAY_NAME_MAX_LENGTH} characters.`;
  }
  if (CONTROL_CHARACTERS.test(displayName)) return "Display names must be a single line.";
  return null;
}

/** `null`/empty clears the status message; otherwise it is trimmed and checked. */
export function normalizeStatusText(raw: string | null): string | null {
  if (raw === null) return null;
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  if (trimmed.length > STATUS_TEXT_MAX_LENGTH) {
    throw new AppError(
      "invalid_status_text",
      `Status messages can be at most ${STATUS_TEXT_MAX_LENGTH} characters.`,
      400,
    );
  }
  if (CONTROL_CHARACTERS.test(trimmed)) {
    throw new AppError("invalid_status_text", "Status messages must be a single line.", 400);
  }
  return trimmed;
}

export function normalizeTheme(raw: string | null): string | null {
  if (raw === null || raw.trim() === "") return null;
  const trimmed = raw.trim();
  if (!THEME_PATTERN.test(trimmed)) {
    throw new AppError("invalid_theme", "That is not a theme id.", 400);
  }
  return trimmed;
}

/** SQLite's `LIKE` treats ASCII case-insensitively; only wildcards need escaping. */
export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (character) => `\\${character}`);
}

/** `better-sqlite3` throws a `SqliteError` with a `code`; read it without a cast. */
export function isUniqueViolation(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const code = "code" in error ? error.code : undefined;
  if (code === "SQLITE_CONSTRAINT_UNIQUE" || code === "SQLITE_CONSTRAINT_PRIMARYKEY") return true;
  const message = "message" in error ? error.message : undefined;
  return typeof message === "string" && message.includes("UNIQUE constraint failed");
}

export interface CreateUserInput {
  handle: string;
  /** Defaults to the handle, which the person can change afterwards (`FR-4`). */
  displayName?: string;
  passwordHash: string;
  isAdmin?: boolean;
  isActive?: boolean;
}

export interface UserService {
  create(input: CreateUserInput): Account;
  getAccount(id: number): Account | undefined;
  getByHandle(handle: string): Account | undefined;
  updateProfile(id: number, patch: ProfilePatch): Account;
  setAvatarKey(id: number, avatarKey: string | null): void;
  setPasswordHash(id: number, passwordHash: string): void;
  /** Activation flag; an invite for a deactivated account reactivates it. */
  setActive(id: number, active: boolean): void;
  /** Stamps the first-run step once; a second call leaves the time alone. */
  setOnboarded(id: number, at?: number): void;
  search(query: string, viewerId: number, limit?: number): Account[];
  /** `D-48`: a private agent is visible only to users granted `agent_access`. */
  visibleTo(viewerId: number, account: Account): boolean;
  toPublic(account: Account, presence: Presence): PublicUser;
  toProfile(account: Account, presence: Presence): MeProfile;
}

export function createUserService(db: Db, options: { now?: () => number } = {}): UserService {
  const now = options.now ?? Date.now;

  function requireAccount(id: number): Account {
    const account = db.get<UserRow>(`SELECT * FROM users WHERE id = ?`, id);
    if (account === undefined) throw new AppError("not_found", "No such user.", 404);
    return mapAccount(account);
  }

  return {
    create(input: CreateUserInput): Account {
      const handle = normalizeHandle(input.handle);
      const problem = handleProblem(handle);
      if (problem !== null) throw new AppError("invalid_handle", problem, 400);
      const displayName = (input.displayName ?? handle).trim();
      const nameProblem = displayNameProblem(displayName);
      if (nameProblem !== null) throw new AppError("invalid_display_name", nameProblem, 400);

      let id: number;
      try {
        const result = db.run(
          `INSERT INTO users (handle, display_name, password_hash, is_admin, is_active, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
          handle,
          displayName,
          input.passwordHash,
          input.isAdmin === true ? 1 : 0,
          input.isActive === false ? 0 : 1,
          now(),
        );
        id = Number(result.lastInsertRowid);
      } catch (error) {
        if (isUniqueViolation(error)) {
          throw new AppError("handle_taken", `@${handle} is already taken.`, 409);
        }
        throw error;
      }
      return requireAccount(id);
    },

    getAccount(id: number): Account | undefined {
      const row = db.get<UserRow>(`SELECT * FROM users WHERE id = ?`, id);
      return row === undefined ? undefined : mapAccount(row);
    },

    getByHandle(handle: string): Account | undefined {
      const row = db.get<UserRow>(`SELECT * FROM users WHERE handle = ?`, normalizeHandle(handle));
      return row === undefined ? undefined : mapAccount(row);
    },

    updateProfile(id: number, patch: ProfilePatch): Account {
      const assignments: string[] = [];
      const params: SqlValue[] = [];

      if (patch.displayName !== undefined) {
        const displayName = patch.displayName.trim();
        const problem = displayNameProblem(displayName);
        if (problem !== null) throw new AppError("invalid_display_name", problem, 400);
        assignments.push("display_name = ?");
        params.push(displayName);
      }
      if (patch.statusText !== undefined) {
        assignments.push("status_text = ?");
        params.push(normalizeStatusText(patch.statusText));
      }
      if (patch.theme !== undefined) {
        assignments.push("theme = ?");
        params.push(normalizeTheme(patch.theme));
      }
      if (patch.themeMode !== undefined) {
        assignments.push("theme_mode = ?");
        params.push(patch.themeMode);
      }
      if (patch.transcriptMode !== undefined) {
        assignments.push("transcript_mode = ?");
        params.push(patch.transcriptMode);
      }
      if (assignments.length === 0) return requireAccount(id);

      const result = db.run(
        `UPDATE users SET ${assignments.join(", ")} WHERE id = ? AND is_active = 1`,
        ...params,
        id,
      );
      if (result.changes !== 1) throw new AppError("not_found", "No such user.", 404);
      return requireAccount(id);
    },

    setAvatarKey(id: number, avatarKey: string | null): void {
      db.run(`UPDATE users SET avatar_key = ? WHERE id = ?`, avatarKey, id);
    },

    setPasswordHash(id: number, passwordHash: string): void {
      db.run(`UPDATE users SET password_hash = ? WHERE id = ?`, passwordHash, id);
    },

    setActive(id: number, active: boolean): void {
      db.run(`UPDATE users SET is_active = ? WHERE id = ?`, active ? 1 : 0, id);
    },

    setOnboarded(id: number, at: number = now()): void {
      db.run(
        `UPDATE users SET onboarded_at = ? WHERE id = ? AND onboarded_at IS NULL`,
        at,
        id,
      );
    },

    search(query: string, viewerId: number, limit = DIRECTORY_RESULT_LIMIT): Account[] {
      // People are always listed; agents only when public or granted (`D-48`).
      const visible = `(kind = 'person' OR EXISTS (
            SELECT 1 FROM agent_configs ac
             WHERE ac.user_id = users.id
               AND (ac.is_public = 1 OR EXISTS (
                     SELECT 1 FROM agent_access aa
                      WHERE aa.agent_user_id = users.id AND aa.user_id = ?
                   ))
          ))`;
      const term = query.trim();
      if (term === "") {
        return db
          .all<UserRow>(
            `SELECT * FROM users
              WHERE is_active = 1 AND ${visible}
              ORDER BY display_name COLLATE NOCASE, id
              LIMIT ?`,
            viewerId,
            limit,
          )
          .map(mapAccount);
      }
      const needle = `%${escapeLike(term)}%`;
      const prefix = `${escapeLike(term)}%`;
      return db
        .all<UserRow>(
          `SELECT * FROM users
            WHERE is_active = 1
              AND ${visible}
              AND (handle LIKE ? ESCAPE '\\' OR display_name LIKE ? ESCAPE '\\')
            ORDER BY CASE
                       WHEN handle LIKE ? ESCAPE '\\' OR display_name LIKE ? ESCAPE '\\'
                       THEN 0 ELSE 1
                     END,
                     display_name COLLATE NOCASE,
                     id
            LIMIT ?`,
          viewerId,
          needle,
          needle,
          prefix,
          prefix,
          limit,
        )
        .map(mapAccount);
    },

    visibleTo(viewerId: number, account: Account): boolean {
      if (account.kind === "person") return true;
      const row = db.get<{ ok: number }>(
        `SELECT 1 AS ok FROM agent_configs ac
          WHERE ac.user_id = ?
            AND (ac.is_public = 1 OR EXISTS (
                  SELECT 1 FROM agent_access aa
                   WHERE aa.agent_user_id = ac.user_id AND aa.user_id = ?
                ))`,
        account.id,
        viewerId,
      );
      return row !== undefined;
    },

    toPublic(account: Account, presence: Presence): PublicUser {
      return {
        id: account.id,
        handle: account.handle,
        displayName: account.displayName,
        avatarUrl: account.avatarKey === null ? null : avatarUrl(account.id),
        statusText: account.statusText,
        presence,
        lastSeenAt: account.lastSeenAt,
      };
    },

    toProfile(account: Account, presence: Presence): MeProfile {
      return {
        ...this.toPublic(account, presence),
        isAdmin: account.isAdmin,
        createdAt: account.createdAt,
        preferences: account.preferences,
        needsProfile: account.onboardedAt === null,
      };
    },
  };
}

/**
 * Live presence. The realtime service derives `online`/`away`/`offline` from
 * sockets, reported visibility and idleness (`FR-9`); an app built without the
 * realtime plugin has no decorator and falls back to the hub's socket count,
 * where `away` is not observable.
 */
export function presenceOf(app: FastifyInstance, userId: number): Presence {
  // Agents have no presence at all (`D-41`): even a socket registered against
  // one reports offline, so the UI never shows them online.
  const kind = app.db.get<{ kind: string }>(`SELECT kind FROM users WHERE id = ?`, userId)?.kind;
  if (kind === "agent") return "offline";
  const presence = app.presence;
  if (presence !== undefined) return presence.state(userId);
  return app.hub.isOnline(userId) ? "online" : "offline";
}
