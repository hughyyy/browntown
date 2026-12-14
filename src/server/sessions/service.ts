/**
 * Sessions: one row per signed-in device (`D-23`, `FR-2`, `FR-39`).
 *
 * The cookie carries a 256-bit random token; only its SHA-256 is stored, so a
 * database dump cannot be replayed as a login. A session is live while it is
 * neither revoked nor expired; `touch` slides both the row and (via the caller)
 * the cookie by 30 days, writing at most once per five minutes so a chatty
 * client does not turn every request into a write.
 */
import { createHash, randomBytes } from "node:crypto";
import type { SessionInfo, ThemeMode, TranscriptMode } from "../../shared/types.js";
import type { Db } from "../db.js";
import { describeDevice } from "./device.js";

export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const SESSION_TOUCH_INTERVAL_MS = 5 * 60 * 1000;

const TOKEN_BYTES = 32;

/** The account fields a request needs, minus anything secret. */
export interface SessionUser {
  id: number;
  handle: string;
  displayName: string;
  avatarKey: string | null;
  statusText: string | null;
  theme: string | null;
  themeMode: ThemeMode;
  transcriptMode: TranscriptMode;
  isAdmin: boolean;
  createdAt: number;
  lastSeenAt: number | null;
}

export interface SessionRecord {
  id: number;
  userId: number;
  createdAt: number;
  lastUsedAt: number;
  expiresAt: number;
  revokedAt: number | null;
  userAgent: string | null;
}

export interface LiveSession {
  session: SessionRecord;
  user: SessionUser;
}

interface LiveRow {
  session_id: number;
  user_id: number;
  created_at: number;
  last_used_at: number;
  expires_at: number;
  revoked_at: number | null;
  user_agent: string | null;
  handle: string;
  display_name: string;
  avatar_key: string | null;
  status_text: string | null;
  theme: string | null;
  theme_mode: ThemeMode;
  transcript_mode: TranscriptMode;
  is_admin: number;
  is_active: number;
  user_created_at: number;
  last_seen_at: number | null;
}

const SESSION_COLUMNS = `s.id AS session_id, s.user_id, s.created_at, s.last_used_at,
  s.expires_at, s.revoked_at, s.user_agent`;

export function hashSessionToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export function generateSessionToken(): string {
  return randomBytes(TOKEN_BYTES).toString("base64url");
}

/**
 * Resolves a cookie token to a live session and its account, or null. Revoked,
 * expired and deactivated accounts are all null — the caller cannot tell which.
 */
export function resolveSession(db: Db, token: string, now: number = Date.now()): LiveSession | null {
  const row = db.get<LiveRow>(
    `SELECT ${SESSION_COLUMNS},
            u.handle, u.display_name, u.avatar_key, u.status_text, u.theme,
            u.theme_mode, u.transcript_mode, u.is_admin, u.is_active,
            u.created_at AS user_created_at, u.last_seen_at
       FROM sessions s
       JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ?`,
    hashSessionToken(token),
  );
  if (row === undefined) return null;
  if (row.revoked_at !== null || row.expires_at <= now || row.is_active !== 1) return null;
  return {
    session: {
      id: row.session_id,
      userId: row.user_id,
      createdAt: row.created_at,
      lastUsedAt: row.last_used_at,
      expiresAt: row.expires_at,
      revokedAt: row.revoked_at,
      userAgent: row.user_agent,
    },
    user: {
      id: row.user_id,
      handle: row.handle,
      displayName: row.display_name,
      avatarKey: row.avatar_key,
      statusText: row.status_text,
      theme: row.theme,
      themeMode: row.theme_mode,
      transcriptMode: row.transcript_mode,
      isAdmin: row.is_admin === 1,
      createdAt: row.user_created_at,
      lastSeenAt: row.last_seen_at,
    },
  };
}

/**
 * Records activity. Writes only when the last write is at least five minutes
 * old, so it is cheap enough to run on every authenticated request. Returns
 * true when it wrote, which is the caller's signal to refresh the cookie.
 */
export function touchSession(db: Db, sessionId: number, now: number = Date.now()): boolean {
  return db.transaction(() => {
    const update = db.run(
      `UPDATE sessions
          SET last_used_at = ?, expires_at = ?
        WHERE id = ? AND revoked_at IS NULL AND last_used_at <= ?`,
      now,
      now + SESSION_TTL_MS,
      sessionId,
      now - SESSION_TOUCH_INTERVAL_MS,
    );
    if (update.changes !== 1) return false;
    db.run(
      `UPDATE users SET last_seen_at = ?
        WHERE id = (SELECT user_id FROM sessions WHERE id = ?)`,
      now,
      sessionId,
    );
    return true;
  });
}

export interface SessionService {
  create(userId: number, userAgent: string | null): { token: string; session: SessionRecord };
  validate(token: string): LiveSession | null;
  touch(sessionId: number): boolean;
  list(userId: number): SessionRecord[];
  revoke(id: number, userId: number): boolean;
  /** Revokes every other live session of the user; returns their ids. */
  revokeOthers(userId: number, keepId: number): number[];
  /** Revokes every live session of the user; returns their ids. */
  revokeAll(userId: number): number[];
  toInfo(session: SessionRecord, currentId: number): SessionInfo;
}

interface SessionRow {
  id: number;
  user_id: number;
  created_at: number;
  last_used_at: number;
  expires_at: number;
  revoked_at: number | null;
  user_agent: string | null;
}

function mapSession(row: SessionRow): SessionRecord {
  return {
    id: row.id,
    userId: row.user_id,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at,
    userAgent: row.user_agent,
  };
}

export function createSessionService(db: Db, options: { now?: () => number } = {}): SessionService {
  const now = options.now ?? Date.now;

  return {
    create(userId: number, userAgent: string | null): { token: string; session: SessionRecord } {
      const token = generateSessionToken();
      const at = now();
      const result = db.run(
        `INSERT INTO sessions (user_id, token_hash, created_at, last_used_at, expires_at, user_agent)
         VALUES (?, ?, ?, ?, ?, ?)`,
        userId,
        hashSessionToken(token),
        at,
        at,
        at + SESSION_TTL_MS,
        userAgent,
      );
      db.run(`UPDATE users SET last_seen_at = ? WHERE id = ?`, at, userId);
      return {
        token,
        session: {
          id: Number(result.lastInsertRowid),
          userId,
          createdAt: at,
          lastUsedAt: at,
          expiresAt: at + SESSION_TTL_MS,
          revokedAt: null,
          userAgent,
        },
      };
    },

    validate(token: string): LiveSession | null {
      return resolveSession(db, token, now());
    },

    touch(sessionId: number): boolean {
      return touchSession(db, sessionId, now());
    },

    list(userId: number): SessionRecord[] {
      return db
        .all<SessionRow>(
          `SELECT id, user_id, created_at, last_used_at, expires_at, revoked_at, user_agent
             FROM sessions
            WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ?
            ORDER BY last_used_at DESC, id DESC`,
          userId,
          now(),
        )
        .map(mapSession);
    },

    revoke(id: number, userId: number): boolean {
      const result = db.run(
        `UPDATE sessions SET revoked_at = ?
          WHERE id = ? AND user_id = ? AND revoked_at IS NULL`,
        now(),
        id,
        userId,
      );
      return result.changes === 1;
    },

    revokeOthers(userId: number, keepId: number): number[] {
      const at = now();
      return db.transaction(() => {
        const rows = db.all<{ id: number }>(
          `SELECT id FROM sessions
            WHERE user_id = ? AND id <> ? AND revoked_at IS NULL`,
          userId,
          keepId,
        );
        db.run(
          `UPDATE sessions SET revoked_at = ?
            WHERE user_id = ? AND id <> ? AND revoked_at IS NULL`,
          at,
          userId,
          keepId,
        );
        return rows.map((row) => row.id);
      });
    },

    revokeAll(userId: number): number[] {
      const at = now();
      return db.transaction(() => {
        const rows = db.all<{ id: number }>(
          `SELECT id FROM sessions WHERE user_id = ? AND revoked_at IS NULL`,
          userId,
        );
        db.run(
          `UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL`,
          at,
          userId,
        );
        return rows.map((row) => row.id);
      });
    },

    toInfo(session: SessionRecord, currentId: number): SessionInfo {
      return {
        id: session.id,
        createdAt: session.createdAt,
        lastUsedAt: session.lastUsedAt,
        expiresAt: session.expiresAt,
        device: describeDevice(session.userAgent),
        userAgent: session.userAgent,
        current: session.id === currentId,
      };
    },
  };
}
