/**
 * Mini-app sessions, escrow, state, actions, storage and admin mutations
 * (`FR-64`…`FR-68`, `NFR-19`, `NFR-20`, `docs/09-miniapps.md` §14 wins).
 *
 * Every token movement runs inside one SQLite transaction with the row change
 * it pays for, through `ledger.spend` / ledger inserts for payouts and refunds.
 * Public views never expose another player's private blob, the action payload
 * never reaches an event line or log, and every session mutation bumps
 * `updated_at` and broadcasts `miniapp.session.updated`.
 */
import type {
  GameActionView,
  GamePayout,
  GamePlayerView,
  GameSessionStatus,
  GameSessionView,
  MiniAppManifest,
  MiniAppPermission,
  MiniAppView,
} from "../../shared/types.js";
import { appendAudit } from "../admin/audit.js";
import type { Db } from "../db.js";
import { AppError } from "../errors.js";
import { emitEvent, type EventLogger } from "../observability/events.js";
import type { Hub } from "../realtime/hub.js";
import { balance, dayStart, ensureDailyGrant, governanceSetting, spend } from "../tokens/ledger.js";
import { parseManifest, type NormalizedManifest } from "./manifest.js";
import { prepareBundle, removeBundle, writeBundle } from "./store.js";

export const MAX_OPEN_SESSIONS = 5;
export const MAX_POT_FACTOR = 10;
export const MAX_STATE_BYTES = 4 * 1024;
export const MAX_SESSION_INPUT_BYTES = 1024;
export const MAX_PRIVATE_STATE_BYTES = 2 * 1024;
export const MAX_ACTION_TYPE_CHARS = 32;
export const MAX_ACTION_PAYLOAD_BYTES = 2 * 1024;
export const ACTION_RATE_LIMIT = 10;
export const ACTION_RATE_WINDOW_MS = 5_000;
export const STORAGE_KEY_MAX_CHARS = 64;
export const STORAGE_VALUE_MAX_BYTES = 8 * 1024;
export const STORAGE_KEYS_MAX = 32;
export const ABANDON_AFTER_MS = 24 * 60 * 60 * 1000;

interface AppRow {
  id: string;
  name: string;
  version: string;
  description: string | null;
  entry: string;
  icon: string | null;
  manifest_json: string;
  max_stake: number;
  max_payout: number;
  enabled: number;
  builtin: number;
  storage_bytes: number;
  installed_by: number | null;
  installed_at: number;
  updated_at: number;
}

interface SessionRow {
  id: number;
  app_id: string;
  conversation_id: number;
  owner_id: number;
  status: GameSessionStatus;
  input_json: string | null;
  state_blob: string | null;
  state_version: number;
  action_seq: number;
  pot: number;
  max_stake: number;
  max_payout: number;
  payouts_json: string | null;
  minted: number;
  settled_by: number | null;
  settled_at: number | null;
  created_at: number;
  updated_at: number;
}

interface PlayerRow {
  session_id: number;
  user_id: number;
  staked: number;
  private_blob: string | null;
  joined_at: number;
}

export interface AdminMiniAppView extends MiniAppView {
  storageBytes: number;
  channelIds: number[];
  openSessions: number;
}

export interface AdminSessionView extends Omit<GameSessionView, "privateBlob"> {
  privateBlob: null;
  appName: string;
  ownerHandle: string | null;
  updatedAt: number;
}

export interface AuditOptions {
  ip?: string | null;
}

const EMPTY_MANIFEST: MiniAppManifest = {
  id: "",
  name: "",
  version: "0.0.0",
  entry: "index.html",
  players: { min: 1, max: 1 },
  permissions: [],
};

function appManifest(row: AppRow): NormalizedManifest {
  try {
    const parsed = JSON.parse(row.manifest_json) as unknown;
    return parseManifest(parsed);
  } catch {
    return {
      ...EMPTY_MANIFEST,
      id: row.id,
      name: row.name,
      version: row.version,
      entry: row.entry,
      ...(row.description === null ? {} : { description: row.description }),
      ...(row.icon === null ? {} : { icon: row.icon }),
      maxStake: row.max_stake,
      maxPayout: row.max_payout,
    };
  }
}

function appView(row: AppRow): MiniAppView {
  const manifest = appManifest(row);
  return {
    id: row.id,
    name: row.name,
    version: row.version,
    description: row.description,
    icon: row.icon,
    entry: row.entry,
    players: manifest.players,
    permissions: manifest.permissions,
    maxStake: row.max_stake,
    maxPayout: row.max_payout,
    enabled: row.enabled === 1,
    builtin: row.builtin === 1,
  };
}

function adminAppView(db: Db, row: AppRow): AdminMiniAppView {
  return {
    ...appView(row),
    storageBytes: row.storage_bytes,
    channelIds: db
      .all<{ conversation_id: number }>(
        `SELECT conversation_id FROM miniapp_channels WHERE app_id = ? ORDER BY conversation_id`,
        row.id,
      )
      .map((entry) => entry.conversation_id),
    openSessions:
      db.get<{ n: number }>(
        `SELECT COUNT(*) AS n FROM game_sessions WHERE app_id = ? AND status = 'open'`,
        row.id,
      )?.n ?? 0,
  };
}

function loadApp(db: Db, appId: string): AppRow {
  const row = db.get<AppRow>(`SELECT * FROM miniapps WHERE id = ?`, appId);
  if (row === undefined) throw new AppError("not_found", "Mini-app not found", 404);
  return row;
}

function loadSession(db: Db, sessionId: number): SessionRow {
  const row = db.get<SessionRow>(`SELECT * FROM game_sessions WHERE id = ?`, sessionId);
  if (row === undefined) throw new AppError("not_found", "Session not found", 404);
  return row;
}

/** Mirrors `access.isMember`: channels are readable by every active user. */
export function assertConversationMember(
  db: Db,
  conversationId: number,
  userId: number,
): void {
  const row = db.get<{ ok: number }>(
    `SELECT 1 AS ok
       FROM conversations c
       JOIN users u ON u.id = ? AND u.is_active = 1
      WHERE c.id = ?
        AND (c.kind = 'channel'
             OR EXISTS (
               SELECT 1 FROM conversation_members m
                WHERE m.conversation_id = c.id AND m.user_id = ?
             ))`,
    userId,
    conversationId,
    userId,
  );
  if (row === undefined) throw new AppError("not_found", "Not found", 404);
}

function appAllowedInConversation(db: Db, appId: string, conversationId: number): boolean {
  const restricted = db.get<{ ok: number }>(
    `SELECT 1 AS ok FROM miniapp_channels WHERE app_id = ? LIMIT 1`,
    appId,
  );
  if (restricted === undefined) return true;
  return (
    db.get<{ ok: number }>(
      `SELECT 1 AS ok FROM miniapp_channels WHERE app_id = ? AND conversation_id = ?`,
      appId,
      conversationId,
    ) !== undefined
  );
}

function assertAppUsable(
  db: Db,
  row: AppRow,
  conversationId: number,
): NormalizedManifest {
  if (row.enabled !== 1) {
    throw new AppError("app_disabled", "This mini-app is disabled", 403);
  }
  if (!appAllowedInConversation(db, row.id, conversationId)) {
    throw new AppError("app_not_allowed", "This mini-app is not available in this conversation", 403);
  }
  return appManifest(row);
}

function requirePermission(manifest: MiniAppManifest, permission: MiniAppPermission): void {
  if (!manifest.permissions.includes(permission)) {
    throw new AppError("forbidden", `This mini-app lacks the ${permission} permission`, 403);
  }
}

function parseStoredJson(text: string | null): unknown | null {
  if (text === null) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

function parseStoredInput(text: string | null): Record<string, unknown> | null {
  const parsed = parseStoredJson(text);
  return isPlainRecord(parsed) ? parsed : null;
}

function serializeSessionInput(input: unknown): string | null {
  if (input === undefined) return null;
  if (!isPlainRecord(input)) {
    throw new AppError("invalid_input", "input must be a JSON object", 400);
  }
  let serialized: string | undefined;
  try {
    serialized = JSON.stringify(input);
  } catch {
    throw new AppError("invalid_input", "input must be a JSON object", 400);
  }
  if (typeof serialized !== "string") {
    throw new AppError("invalid_input", "input must be a JSON object", 400);
  }
  if (Buffer.byteLength(serialized, "utf8") > MAX_SESSION_INPUT_BYTES) {
    throw new AppError(
      "input_too_large",
      `input may be at most ${MAX_SESSION_INPUT_BYTES} bytes`,
      400,
    );
  }
  return serialized;
}

function parseStoredPayouts(text: string | null): GamePayout[] | null {
  if (text === null) return null;
  try {
    const parsed = JSON.parse(text) as unknown;
    if (!Array.isArray(parsed)) return null;
    return parsed as GamePayout[];
  } catch {
    return null;
  }
}

function sessionView(db: Db, session: SessionRow, viewerId: number | null): GameSessionView {
  const players: GamePlayerView[] = db
    .all<PlayerRow>(
      `SELECT * FROM game_players WHERE session_id = ? ORDER BY joined_at, user_id`,
      session.id,
    )
    .map((row) => ({ userId: row.user_id, staked: row.staked }));
  const actions: GameActionView[] = db
    .all<{
      seq: number;
      user_id: number;
      type: string;
      payload: string | null;
      at: number;
    }>(
      `SELECT seq, user_id, type, payload, at FROM game_actions
        WHERE session_id = ? ORDER BY seq`,
      session.id,
    )
    .map((row) => ({
      seq: row.seq,
      userId: row.user_id,
      type: row.type,
      payload: parseStoredJson(row.payload),
      at: row.at,
    }));
  const own =
    viewerId === null
      ? undefined
      : db.get<{ private_blob: string | null }>(
          `SELECT private_blob FROM game_players WHERE session_id = ? AND user_id = ?`,
          session.id,
          viewerId,
        );
  return {
    id: session.id,
    appId: session.app_id,
    conversationId: session.conversation_id,
    ownerId: session.owner_id,
    status: session.status,
    input: parseStoredInput(session.input_json),
    players,
    pot: session.pot,
    maxStake: session.max_stake,
    maxPayout: session.max_payout,
    stateVersion: session.state_version,
    stateBlob: parseStoredJson(session.state_blob),
    privateBlob: parseStoredJson(own?.private_blob ?? null),
    actions,
    payouts: parseStoredPayouts(session.payouts_json),
    minted: session.minted,
    createdAt: session.created_at,
    settledAt: session.settled_at,
  };
}

function broadcastSession(db: Db, hub: Hub, sessionId: number): void {
  const row = db.get<{ conversation_id: number; state_version: number; action_seq: number }>(
    `SELECT conversation_id, state_version, action_seq FROM game_sessions WHERE id = ?`,
    sessionId,
  );
  if (row === undefined) return;
  hub.broadcast(row.conversation_id, {
    t: "miniapp.session.updated",
    conversationId: row.conversation_id,
    sessionId,
    stateVersion: row.state_version,
    actionSeq: row.action_seq,
  });
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function charLength(value: string): number {
  return Array.from(value).length;
}

function validateKey(key: string): void {
  if (charLength(key) < 1 || charLength(key) > STORAGE_KEY_MAX_CHARS) {
    throw new AppError(
      "invalid_key",
      `Storage keys must be 1–${STORAGE_KEY_MAX_CHARS} characters`,
      400,
    );
  }
}

// --- app catalogue & admin -------------------------------------------------

export function listApps(
  db: Db,
  viewerId: number,
  conversationId?: number,
): MiniAppView[] {
  if (conversationId !== undefined) {
    assertConversationMember(db, conversationId, viewerId);
  }
  const rows = db.all<AppRow>(
    `SELECT * FROM miniapps WHERE enabled = 1 ORDER BY name COLLATE NOCASE, id`,
  );
  return rows
    .filter(
      (row) =>
        conversationId === undefined || appAllowedInConversation(db, row.id, conversationId),
    )
    .map(appView);
}

export function listAdminApps(db: Db): AdminMiniAppView[] {
  return db
    .all<AppRow>(`SELECT * FROM miniapps ORDER BY name COLLATE NOCASE, id`)
    .map((row) => adminAppView(db, row));
}

export interface InstallUploadedOptions {
  uploadDir: string;
  now?: number;
  logger?: EventLogger;
  ip?: string | null;
}

export function installUploaded(
  db: Db,
  buffer: Buffer,
  adminId: number,
  options: InstallUploadedOptions,
): AdminMiniAppView {
  const now = options.now ?? Date.now();
  const bundle = prepareBundle(buffer);
  const { manifest } = bundle;
  const existing = db.get<AppRow>(`SELECT * FROM miniapps WHERE id = ?`, manifest.id);
  if (existing?.builtin === 1) {
    throw new AppError("builtin_app", "Built-in apps cannot be replaced by upload", 409);
  }
  if (existing !== undefined) {
    const open = db.get<{ n: number }>(
      `SELECT COUNT(*) AS n FROM game_sessions WHERE app_id = ? AND status = 'open'`,
      manifest.id,
    );
    if ((open?.n ?? 0) > 0) {
      throw new AppError("session_open", "Cannot replace an app while a session is open", 409);
    }
  }

  writeBundle(options.uploadDir, bundle);
  const manifestJson = JSON.stringify(manifest);
  db.transaction(() => {
    if (existing === undefined) {
      db.run(
        `INSERT INTO miniapps
           (id, name, version, description, entry, icon, manifest_json, max_stake, max_payout,
            enabled, builtin, storage_bytes, installed_by, installed_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, ?, ?, ?)`,
        manifest.id,
        manifest.name,
        manifest.version,
        manifest.description ?? null,
        manifest.entry,
        manifest.icon ?? null,
        manifestJson,
        manifest.maxStake,
        manifest.maxPayout,
        adminId,
        now,
        now,
      );
    } else {
      db.run(
        `UPDATE miniapps
            SET name = ?, version = ?, description = ?, entry = ?, icon = ?, manifest_json = ?,
                max_stake = ?, max_payout = ?, enabled = 0, builtin = 0, installed_by = ?,
                updated_at = ?
          WHERE id = ?`,
        manifest.name,
        manifest.version,
        manifest.description ?? null,
        manifest.entry,
        manifest.icon ?? null,
        manifestJson,
        manifest.maxStake,
        manifest.maxPayout,
        adminId,
        now,
        manifest.id,
      );
    }
    appendAudit(db, {
      actorId: adminId,
      action: "miniapp.install",
      target: manifest.id,
      detail: JSON.stringify({ version: manifest.version, replaced: existing !== undefined }),
      ip: options.ip ?? null,
      now,
    });
  });
  emitEvent(options.logger, "miniapp.installed", {
    appId: manifest.id,
    version: manifest.version,
    by: adminId,
    replaced: existing !== undefined,
  });
  return adminAppView(db, loadApp(db, manifest.id));
}

export interface UpdateAppInput {
  enabled?: boolean;
  channelIds?: number[];
}

export interface UpdateAppOptions {
  now?: number;
  logger?: EventLogger;
  ip?: string | null;
}

export function updateApp(
  db: Db,
  appId: string,
  input: UpdateAppInput,
  actorId: number,
  options: UpdateAppOptions = {},
): AdminMiniAppView {
  const now = options.now ?? Date.now();
  loadApp(db, appId);
  if (input.enabled === undefined && input.channelIds === undefined) {
    throw new AppError("validation", "Nothing to update", 400);
  }
  if (input.channelIds !== undefined) {
    const unique = [...new Set(input.channelIds)];
    for (const conversationId of unique) {
      if (!Number.isInteger(conversationId) || conversationId <= 0) {
        throw new AppError("invalid_channel", "Invalid channel id", 400);
      }
      const exists = db.get<{ id: number }>(
        `SELECT id FROM conversations WHERE id = ?`,
        conversationId,
      );
      if (exists === undefined) {
        throw new AppError("invalid_channel", "Channel not found", 400);
      }
    }
  }
  db.transaction(() => {
    if (input.enabled !== undefined) {
      db.run(
        `UPDATE miniapps SET enabled = ?, updated_at = ? WHERE id = ?`,
        input.enabled ? 1 : 0,
        now,
        appId,
      );
    } else {
      db.run(`UPDATE miniapps SET updated_at = ? WHERE id = ?`, now, appId);
    }
    if (input.channelIds !== undefined) {
      db.run(`DELETE FROM miniapp_channels WHERE app_id = ?`, appId);
      for (const conversationId of new Set(input.channelIds)) {
        db.run(
          `INSERT INTO miniapp_channels (app_id, conversation_id) VALUES (?, ?)`,
          appId,
          conversationId,
        );
      }
    }
    appendAudit(db, {
      actorId,
      action: "miniapp.update",
      target: appId,
      detail: JSON.stringify({
        ...(input.enabled === undefined ? {} : { enabled: input.enabled }),
        ...(input.channelIds === undefined
          ? {}
          : { channelIds: [...new Set(input.channelIds)] }),
      }),
      ip: options.ip ?? null,
      now,
    });
  });
  emitEvent(options.logger, "miniapp.updated", {
    appId,
    ...(input.enabled === undefined ? {} : { enabled: input.enabled }),
    ...(input.channelIds === undefined
      ? {}
      : { channelRestricted: input.channelIds.length > 0 }),
    by: actorId,
  });
  return adminAppView(db, loadApp(db, appId));
}

export interface DeleteAppOptions {
  uploadDir: string;
  now?: number;
  logger?: EventLogger;
  ip?: string | null;
}

export function deleteApp(
  db: Db,
  appId: string,
  actorId: number,
  options: DeleteAppOptions,
): void {
  const now = options.now ?? Date.now();
  const row = loadApp(db, appId);
  if (row.builtin === 1) {
    throw new AppError("builtin_app", "Built-in apps cannot be deleted, only disabled", 409);
  }
  const open = db.get<{ n: number }>(
    `SELECT COUNT(*) AS n FROM game_sessions WHERE app_id = ? AND status = 'open'`,
    appId,
  );
  if ((open?.n ?? 0) > 0) {
    throw new AppError("session_open", "Cannot delete an app while a session is open", 409);
  }
  db.transaction(() => {
    // Closed sessions are historical records of the deleted app; remove them
    // (players/stakes/actions cascade) so the FK does not block the deletion.
    db.run(`DELETE FROM game_sessions WHERE app_id = ?`, appId);
    db.run(`DELETE FROM miniapp_kv WHERE app_id = ?`, appId);
    db.run(`DELETE FROM miniapp_channels WHERE app_id = ?`, appId);
    db.run(`DELETE FROM miniapps WHERE id = ?`, appId);
    appendAudit(db, {
      actorId,
      action: "miniapp.delete",
      target: appId,
      detail: JSON.stringify({ version: row.version }),
      ip: options.ip ?? null,
      now,
    });
  });
  removeBundle(options.uploadDir, appId);
  emitEvent(options.logger, "miniapp.updated", {
    appId,
    deleted: true,
    by: actorId,
  });
}

// --- sessions --------------------------------------------------------------

export interface SessionOptions {
  now?: number;
  logger?: EventLogger;
  /** Validated launch input (`input_json`, ≤1 KB JSON object). */
  input?: unknown;
}

export function openSession(
  db: Db,
  hub: Hub,
  userId: number,
  appId: string,
  conversationId: number,
  options: SessionOptions = {},
): GameSessionView {
  const now = options.now ?? Date.now();
  assertConversationMember(db, conversationId, userId);
  const app = loadApp(db, appId);
  assertAppUsable(db, app, conversationId);
  const inputJson = serializeSessionInput(options.input);

  const sessionId = db.transaction(() => {
    const open = db.get<{ n: number }>(
      `SELECT COUNT(*) AS n FROM game_sessions
        WHERE app_id = ? AND conversation_id = ? AND status = 'open'`,
      appId,
      conversationId,
    );
    if ((open?.n ?? 0) >= MAX_OPEN_SESSIONS) {
      throw new AppError(
        "session_limit",
        `At most ${MAX_OPEN_SESSIONS} open sessions per app per conversation`,
        409,
      );
    }
    const inserted = db.run(
      `INSERT INTO game_sessions
         (app_id, conversation_id, owner_id, status, input_json, pot, max_stake, max_payout,
          created_at, updated_at)
       VALUES (?, ?, ?, 'open', ?, 0, ?, ?, ?, ?)`,
      appId,
      conversationId,
      userId,
      inputJson,
      app.max_stake,
      app.max_payout,
      now,
      now,
    );
    const id = Number(inserted.lastInsertRowid);
    db.run(
      `INSERT INTO game_players (session_id, user_id, staked, joined_at)
       VALUES (?, ?, 0, ?)`,
      id,
      userId,
      now,
    );
    return id;
  });

  emitEvent(options.logger, "miniapp.session_opened", {
    sessionId,
    appId,
    conversationId,
    ownerId: userId,
  });
  broadcastSession(db, hub, sessionId);
  return sessionView(db, loadSession(db, sessionId), userId);
}

export function getSession(db: Db, viewerId: number, sessionId: number): GameSessionView {
  const session = loadSession(db, sessionId);
  assertConversationMember(db, session.conversation_id, viewerId);
  return sessionView(db, session, viewerId);
}

export function listSessions(
  db: Db,
  viewerId: number,
  conversationId: number,
): GameSessionView[] {
  assertConversationMember(db, conversationId, viewerId);
  const open = db.all<SessionRow>(
    `SELECT * FROM game_sessions
      WHERE conversation_id = ? AND status = 'open'
      ORDER BY id DESC`,
    conversationId,
  );
  const recent = db.all<SessionRow>(
    `SELECT * FROM game_sessions
      WHERE conversation_id = ? AND status <> 'open'
      ORDER BY updated_at DESC, id DESC
      LIMIT 20`,
    conversationId,
  );
  return [...open, ...recent].map((row) => sessionView(db, row, viewerId));
}

export function listAdminSessions(db: Db, limit = 50): AdminSessionView[] {
  const rows = db.all<
    SessionRow & { app_name: string; owner_handle: string | null }
  >(
    `SELECT s.*, a.name AS app_name, u.handle AS owner_handle
       FROM game_sessions s
       JOIN miniapps a ON a.id = s.app_id
       LEFT JOIN users u ON u.id = s.owner_id
      ORDER BY s.updated_at DESC, s.id DESC
      LIMIT ?`,
    limit,
  );
  return rows.map((row) => ({
    ...sessionView(db, row, null),
    privateBlob: null,
    appName: row.app_name,
    ownerHandle: row.owner_handle,
    updatedAt: row.updated_at,
  }));
}

export function joinSession(
  db: Db,
  hub: Hub,
  userId: number,
  sessionId: number,
  options: SessionOptions = {},
): GameSessionView {
  const now = options.now ?? Date.now();
  const session = loadSession(db, sessionId);
  assertConversationMember(db, session.conversation_id, userId);
  if (session.status !== "open") {
    throw new AppError("session_closed", "This session is closed", 409);
  }
  const manifest = appManifest(loadApp(db, session.app_id));
  const joined = db.transaction(() => {
    const current = loadSession(db, sessionId);
    if (current.status !== "open") {
      throw new AppError("session_closed", "This session is closed", 409);
    }
    const existing = db.get<PlayerRow>(
      `SELECT * FROM game_players WHERE session_id = ? AND user_id = ?`,
      sessionId,
      userId,
    );
    if (existing !== undefined) return false;
    const count = db.get<{ n: number }>(
      `SELECT COUNT(*) AS n FROM game_players WHERE session_id = ?`,
      sessionId,
    );
    if ((count?.n ?? 0) >= manifest.players.max) {
      throw new AppError("session_full", "This session is full", 409);
    }
    db.run(
      `INSERT INTO game_players (session_id, user_id, staked, joined_at)
       VALUES (?, ?, 0, ?)`,
      sessionId,
      userId,
      now,
    );
    db.run(`UPDATE game_sessions SET updated_at = ? WHERE id = ?`, now, sessionId);
    return true;
  });
  if (joined) {
    emitEvent(options.logger, "miniapp.joined", {
      sessionId,
      appId: session.app_id,
      conversationId: session.conversation_id,
      userId,
    });
    broadcastSession(db, hub, sessionId);
  }
  return sessionView(db, loadSession(db, sessionId), userId);
}

export interface StakeResult {
  staked: number;
  balance: number;
  pot: number;
}

export function stake(
  db: Db,
  hub: Hub,
  userId: number,
  sessionId: number,
  amount: number,
  options: SessionOptions = {},
): StakeResult {
  const now = options.now ?? Date.now();
  const session = loadSession(db, sessionId);
  assertConversationMember(db, session.conversation_id, userId);
  if (session.status !== "open") {
    throw new AppError("session_closed", "This session is closed", 409);
  }
  const manifest = appManifest(loadApp(db, session.app_id));
  requirePermission(manifest, "stake");
  if (!Number.isInteger(amount) || amount < 1) {
    throw new AppError("invalid_amount", "Stake must be a positive whole number", 400);
  }

  const result = db.transaction((): StakeResult => {
    const current = loadSession(db, sessionId);
    if (current.status !== "open") {
      throw new AppError("session_closed", "This session is closed", 409);
    }
    const player = db.get<PlayerRow>(
      `SELECT * FROM game_players WHERE session_id = ? AND user_id = ?`,
      sessionId,
      userId,
    );
    if (player === undefined) {
      throw new AppError("not_in_session", "Join the session before staking", 403);
    }
    if (player.staked + amount > current.max_stake) {
      throw new AppError("stake_limit", `A player may stake at most ${current.max_stake}`, 409);
    }
    if (current.pot + amount > current.max_stake * MAX_POT_FACTOR) {
      throw new AppError("stake_limit", "The session pot is at its limit", 409);
    }
    const cap = governanceSetting(db, "game_daily_stake_cap");
    const stakedToday =
      db.get<{ total: number | null }>(
        `SELECT SUM(amount) AS total FROM game_stakes
          WHERE user_id = ? AND at >= ?`,
        userId,
        dayStart(now),
      )?.total ?? 0;
    if (stakedToday + amount > cap) {
      throw new AppError("stake_limit", `Daily stake cap is ${cap} tokens`, 409);
    }
    const newBalance = spend(db, {
      userId,
      reason: "game_stake",
      cost: amount,
      refType: "game_session",
      refId: sessionId,
      now,
    });
    db.run(
      `INSERT INTO game_stakes (session_id, user_id, amount, at) VALUES (?, ?, ?, ?)`,
      sessionId,
      userId,
      amount,
      now,
    );
    const newStaked = player.staked + amount;
    db.run(
      `UPDATE game_players SET staked = ? WHERE session_id = ? AND user_id = ?`,
      newStaked,
      sessionId,
      userId,
    );
    const newPot = current.pot + amount;
    db.run(
      `UPDATE game_sessions SET pot = ?, updated_at = ? WHERE id = ?`,
      newPot,
      now,
      sessionId,
    );
    return { staked: newStaked, balance: newBalance, pot: newPot };
  });

  emitEvent(options.logger, "miniapp.staked", {
    sessionId,
    appId: session.app_id,
    conversationId: session.conversation_id,
    userId,
    amount,
    staked: result.staked,
    pot: result.pot,
  });
  broadcastSession(db, hub, sessionId);
  return result;
}

function serializeBlob(blob: unknown, maxBytes: number): string {
  const serialized = JSON.stringify(blob);
  if (serialized === undefined) {
    throw new AppError("invalid_blob", "The blob must be JSON serialisable", 400);
  }
  if (Buffer.byteLength(serialized, "utf8") > maxBytes) {
    throw new AppError(
      "state_too_large",
      `The blob may be at most ${maxBytes} bytes`,
      400,
    );
  }
  return serialized;
}

export function setState(
  db: Db,
  hub: Hub,
  userId: number,
  sessionId: number,
  blob: unknown,
  options: SessionOptions = {},
): { version: number } {
  const now = options.now ?? Date.now();
  const session = loadSession(db, sessionId);
  assertConversationMember(db, session.conversation_id, userId);
  if (session.status !== "open") {
    throw new AppError("session_closed", "This session is closed", 409);
  }
  const manifest = appManifest(loadApp(db, session.app_id));
  requirePermission(manifest, "state");
  const player = db.get<PlayerRow>(
    `SELECT * FROM game_players WHERE session_id = ? AND user_id = ?`,
    sessionId,
    userId,
  );
  if (session.owner_id !== userId && (player === undefined || player.staked <= 0)) {
    throw new AppError(
      "forbidden",
      "Only the owner or a staked player can set shared state",
      403,
    );
  }
  const serialized = serializeBlob(blob, MAX_STATE_BYTES);

  const version = db.transaction(() => {
    const current = loadSession(db, sessionId);
    if (current.status !== "open") {
      throw new AppError("session_closed", "This session is closed", 409);
    }
    const next = current.state_version + 1;
    db.run(
      `UPDATE game_sessions SET state_blob = ?, state_version = ?, updated_at = ? WHERE id = ?`,
      serialized,
      next,
      now,
      sessionId,
    );
    return next;
  });

  emitEvent(options.logger, "miniapp.state", {
    sessionId,
    appId: session.app_id,
    conversationId: session.conversation_id,
    userId,
    stateVersion: version,
  });
  broadcastSession(db, hub, sessionId);
  return { version };
}

export function setPrivateState(
  db: Db,
  hub: Hub,
  userId: number,
  sessionId: number,
  blob: unknown,
  options: SessionOptions = {},
): { ok: true } {
  const now = options.now ?? Date.now();
  const session = loadSession(db, sessionId);
  assertConversationMember(db, session.conversation_id, userId);
  if (session.status !== "open") {
    throw new AppError("session_closed", "This session is closed", 409);
  }
  const manifest = appManifest(loadApp(db, session.app_id));
  requirePermission(manifest, "state");
  const player = db.get<PlayerRow>(
    `SELECT * FROM game_players WHERE session_id = ? AND user_id = ?`,
    sessionId,
    userId,
  );
  if (player === undefined) {
    throw new AppError("not_in_session", "Join the session first", 403);
  }
  const serialized = serializeBlob(blob, MAX_PRIVATE_STATE_BYTES);

  db.transaction(() => {
    db.run(
      `UPDATE game_players SET private_blob = ? WHERE session_id = ? AND user_id = ?`,
      serialized,
      sessionId,
      userId,
    );
    db.run(`UPDATE game_sessions SET updated_at = ? WHERE id = ?`, now, sessionId);
  });
  emitEvent(options.logger, "miniapp.state", {
    sessionId,
    appId: session.app_id,
    conversationId: session.conversation_id,
    userId,
    kind: "private",
  });
  broadcastSession(db, hub, sessionId);
  return { ok: true };
}

export function appendAction(
  db: Db,
  hub: Hub,
  userId: number,
  sessionId: number,
  type: string,
  payload: unknown,
  options: SessionOptions = {},
): { seq: number } {
  const now = options.now ?? Date.now();
  const session = loadSession(db, sessionId);
  assertConversationMember(db, session.conversation_id, userId);
  if (session.status !== "open") {
    throw new AppError("session_closed", "This session is closed", 409);
  }
  const manifest = appManifest(loadApp(db, session.app_id));
  requirePermission(manifest, "state");
  const player = db.get<PlayerRow>(
    `SELECT * FROM game_players WHERE session_id = ? AND user_id = ?`,
    sessionId,
    userId,
  );
  if (player === undefined) {
    throw new AppError("not_in_session", "Join the session first", 403);
  }
  if (typeof type !== "string" || charLength(type) < 1 || charLength(type) > MAX_ACTION_TYPE_CHARS) {
    throw new AppError(
      "invalid_action",
      `Action type must be 1–${MAX_ACTION_TYPE_CHARS} characters`,
      400,
    );
  }
  const serializedPayload =
    payload === undefined ? null : serializeBlob(payload, MAX_ACTION_PAYLOAD_BYTES);

  const seq = db.transaction(() => {
    const current = loadSession(db, sessionId);
    if (current.status !== "open") {
      throw new AppError("session_closed", "This session is closed", 409);
    }
    const recent =
      db.get<{ n: number }>(
        `SELECT COUNT(*) AS n FROM game_actions
          WHERE session_id = ? AND user_id = ? AND at >= ?`,
        sessionId,
        userId,
        now - ACTION_RATE_WINDOW_MS,
      )?.n ?? 0;
    if (recent >= ACTION_RATE_LIMIT) {
      throw new AppError("rate_limited", "Too many actions; slow down", 429);
    }
    const next = current.action_seq + 1;
    db.run(
      `INSERT INTO game_actions (session_id, seq, user_id, type, payload, at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      sessionId,
      next,
      userId,
      type,
      serializedPayload,
      now,
    );
    db.run(
      `UPDATE game_sessions SET action_seq = ?, updated_at = ? WHERE id = ?`,
      next,
      now,
      sessionId,
    );
    return next;
  });

  emitEvent(options.logger, "miniapp.action", {
    sessionId,
    appId: session.app_id,
    conversationId: session.conversation_id,
    userId,
    type,
    seq,
  });
  broadcastSession(db, hub, sessionId);
  return { seq };
}

interface CleanPayout {
  userId: number;
  amount: number;
}

export function settle(
  db: Db,
  hub: Hub,
  userId: number,
  sessionId: number,
  rawPayouts: unknown,
  options: SessionOptions = {},
): GameSessionView {
  const now = options.now ?? Date.now();
  const session = loadSession(db, sessionId);
  assertConversationMember(db, session.conversation_id, userId);
  const fail = (code: string, message: string, statusCode: number): AppError => {
    emitEvent(options.logger, "miniapp.settlement_failed", {
      sessionId,
      appId: session.app_id,
      conversationId: session.conversation_id,
      userId,
      code,
    });
    return new AppError(code, message, statusCode);
  };

  if (session.owner_id !== userId) {
    throw fail("not_owner", "Only the session owner can settle", 403);
  }
  const manifest = appManifest(loadApp(db, session.app_id));
  if (!manifest.permissions.includes("settle")) {
    throw fail("forbidden", "This mini-app lacks the settle permission", 403);
  }
  if (session.status !== "open") {
    if (session.status === "settled") {
      throw fail("already_settled", "This session is already settled", 409);
    }
    throw fail("session_closed", "This session is closed", 409);
  }

  const outcome = db.transaction(() => {
    const current = loadSession(db, sessionId);
    if (current.status !== "open") {
      if (current.status === "settled") {
        throw fail("already_settled", "This session is already settled", 409);
      }
      throw fail("session_closed", "This session is closed", 409);
    }
    const playerIds = new Set(
      db
        .all<{ user_id: number }>(
          `SELECT user_id FROM game_players WHERE session_id = ?`,
          sessionId,
        )
        .map((row) => row.user_id),
    );
    if (!Array.isArray(rawPayouts)) {
      throw fail("invalid_payout", "Payouts must be an array", 400);
    }
    const payoutList: unknown[] = Array.isArray(rawPayouts) ? rawPayouts : [];
    const payouts: CleanPayout[] = [];
    const seen = new Set<number>();
    for (const entry of payoutList) {
      if (!isPlainRecord(entry)) {
        throw fail("invalid_payout", "Each payout must be {userId, amount}", 400);
      }
      for (const key of Object.keys(entry)) {
        if (key !== "userId" && key !== "amount") {
          throw fail("invalid_payout", "Each payout must be {userId, amount}", 400);
        }
      }
      const payeeId = entry.userId;
      const amount = entry.amount;
      if (typeof payeeId !== "number" || !Number.isInteger(payeeId) || payeeId <= 0) {
        throw fail("invalid_payout", "Payout userId must be a positive integer", 400);
      }
      if (typeof amount !== "number" || !Number.isInteger(amount) || amount < 0) {
        throw fail("invalid_payout", "Payout amount must be a non-negative integer", 400);
      }
      if (seen.has(payeeId)) {
        throw fail("invalid_payout", "Duplicate payout payee", 400);
      }
      if (!playerIds.has(payeeId)) {
        throw fail("invalid_payout", "Payout payee is not a player in this session", 400);
      }
      seen.add(payeeId);
      payouts.push({ userId: payeeId, amount });
    }
    const paid = payouts.reduce((sum, payout) => sum + payout.amount, 0);
    const limit = current.max_payout > 0 ? current.max_payout : current.pot;
    if (paid > limit) {
      if (current.max_payout > 0) {
        throw fail("payout_exceeds_limit", "Payout exceeds the session maxPayout", 409);
      }
      throw fail("payout_exceeds_pot", "Payout exceeds the pot", 409);
    }
    const minted = Math.max(0, paid - current.pot);
    const updated = db.run(
      `UPDATE game_sessions
          SET status = 'settled', payouts_json = ?, minted = ?, settled_by = ?,
              settled_at = ?, updated_at = ?
        WHERE id = ? AND status = 'open'`,
      JSON.stringify(payouts),
      minted,
      userId,
      now,
      now,
      sessionId,
    );
    if (updated.changes !== 1) {
      throw fail("already_settled", "This session is already settled", 409);
    }
    for (const payout of payouts) {
      ensureDailyGrant(db, payout.userId, now);
      db.run(
        `INSERT INTO token_ledger (user_id, delta, reason, ref_type, ref_id, at)
         VALUES (?, ?, 'game_payout', 'game_session', ?, ?)`,
        payout.userId,
        payout.amount,
        String(sessionId),
        now,
      );
    }
    return { paid, minted, pot: current.pot };
  });

  emitEvent(options.logger, "miniapp.settled", {
    sessionId,
    appId: session.app_id,
    conversationId: session.conversation_id,
    pot: outcome.pot,
    paid: outcome.paid,
    minted: outcome.minted,
  });
  broadcastSession(db, hub, sessionId);
  return sessionView(db, loadSession(db, sessionId), userId);
}

/**
 * Ends a zero-stake editing session with status `settled` and no ledger
 * movement (`docs/09-miniapps.md` §15). Used by the host after a successful
 * `attach`; a session with any pot or staked player must use normal settle or
 * cancel so tokens are not bypassed.
 */
export function completeSession(
  db: Db,
  hub: Hub,
  userId: number,
  sessionId: number,
  options: SessionOptions = {},
): GameSessionView {
  const now = options.now ?? Date.now();
  const session = loadSession(db, sessionId);
  assertConversationMember(db, session.conversation_id, userId);
  if (session.owner_id !== userId) {
    throw new AppError("not_owner", "Only the session owner can complete this session", 403);
  }
  const manifest = appManifest(loadApp(db, session.app_id));
  requirePermission(manifest, "attach");
  if (session.status !== "open") {
    if (session.status === "settled") {
      throw new AppError("already_settled", "This session is already settled", 409);
    }
    throw new AppError("session_closed", "This session is closed", 409);
  }

  db.transaction(() => {
    const current = loadSession(db, sessionId);
    if (current.status !== "open") {
      if (current.status === "settled") {
        throw new AppError("already_settled", "This session is already settled", 409);
      }
      throw new AppError("session_closed", "This session is closed", 409);
    }
    const staked =
      db.get<{ total: number | null }>(
        `SELECT SUM(staked) AS total FROM game_players WHERE session_id = ?`,
        sessionId,
      )?.total ?? 0;
    if (current.pot !== 0 || staked !== 0) {
      throw new AppError(
        "session_has_stakes",
        "Only a session with no stakes can be completed this way",
        409,
      );
    }
    const updated = db.run(
      `UPDATE game_sessions
          SET status = 'settled', payouts_json = '[]', minted = 0, settled_by = ?,
              settled_at = ?, updated_at = ?
        WHERE id = ? AND status = 'open'`,
      userId,
      now,
      now,
      sessionId,
    );
    if (updated.changes !== 1) {
      throw new AppError("already_settled", "This session is already settled", 409);
    }
  });

  emitEvent(options.logger, "miniapp.settled", {
    sessionId,
    appId: session.app_id,
    conversationId: session.conversation_id,
    pot: 0,
    paid: 0,
    minted: 0,
  });
  broadcastSession(db, hub, sessionId);
  return sessionView(db, loadSession(db, sessionId), userId);
}

function refundAndClose(
  db: Db,
  hub: Hub,
  session: SessionRow,
  targetStatus: "cancelled" | "abandoned",
  actorId: number,
  now: number,
  logger: EventLogger | undefined,
  audit?: AuditOptions & { enabled?: boolean },
): GameSessionView {
  const refunded = db.transaction(() => {
    const current = loadSession(db, session.id);
    if (current.status !== "open") {
      if (current.status === "settled") {
        throw new AppError("already_settled", "This session is already settled", 409);
      }
      throw new AppError("session_closed", "This session is closed", 409);
    }
    const players = db.all<PlayerRow>(
      `SELECT * FROM game_players WHERE session_id = ? AND staked > 0`,
      session.id,
    );
    let total = 0;
    for (const player of players) {
      total += player.staked;
      ensureDailyGrant(db, player.user_id, now);
      db.run(
        `INSERT INTO token_ledger (user_id, delta, reason, ref_type, ref_id, at)
         VALUES (?, ?, 'game_refund', 'game_session', ?, ?)`,
        player.user_id,
        player.staked,
        String(session.id),
        now,
      );
    }
    db.run(
      `UPDATE game_sessions SET status = ?, updated_at = ? WHERE id = ?`,
      targetStatus,
      now,
      session.id,
    );
    if (audit?.enabled === true) {
      appendAudit(db, {
        actorId,
        action: "miniapp.session.cancel",
        target: `session:${session.id}`,
        detail: JSON.stringify({
          sessionId: session.id,
          appId: session.app_id,
          conversationId: session.conversation_id,
          status: targetStatus,
          refunded: total,
        }),
        ip: audit.ip ?? null,
        now,
      });
    }
    return total;
  });

  emitEvent(logger, "miniapp.cancelled", {
    sessionId: session.id,
    appId: session.app_id,
    conversationId: session.conversation_id,
    by: actorId,
    refunded,
    abandoned: targetStatus === "abandoned",
  });
  broadcastSession(db, hub, session.id);
  return sessionView(db, loadSession(db, session.id), actorId === 0 ? null : actorId);
}

export interface CancelOptions extends SessionOptions {
  isAdmin?: boolean;
  ip?: string | null;
  audit?: boolean;
}

export function cancel(
  db: Db,
  hub: Hub,
  actorId: number,
  sessionId: number,
  options: CancelOptions = {},
): GameSessionView {
  const now = options.now ?? Date.now();
  const session = loadSession(db, sessionId);
  if (actorId !== session.owner_id && options.isAdmin !== true) {
    assertConversationMember(db, session.conversation_id, actorId);
    throw new AppError("forbidden", "Only the owner or an admin can cancel", 403);
  }
  const view = refundAndClose(
    db,
    hub,
    session,
    "cancelled",
    actorId,
    now,
    options.logger,
    options.audit === true
      ? { enabled: true, ...(options.ip === undefined ? {} : { ip: options.ip }) }
      : undefined,
  );
  return view;
}

/** Marks open sessions idle for more than 24 h abandoned and refunds them. */
export function sweepAbandoned(
  db: Db,
  hub: Hub,
  now: number = Date.now(),
  logger?: EventLogger,
): number {
  const cutoff = now - ABANDON_AFTER_MS;
  const stale = db.all<SessionRow>(
    `SELECT * FROM game_sessions
      WHERE status = 'open' AND updated_at < ?
      ORDER BY id`,
    cutoff,
  );
  let closed = 0;
  for (const session of stale) {
    refundAndClose(db, hub, session, "abandoned", 0, now, logger);
    closed += 1;
  }
  return closed;
}

// --- per-app channel storage ----------------------------------------------

function assertStorageApp(
  db: Db,
  appId: string,
  conversationId: number,
  viewerId: number,
): AppRow {
  const app = loadApp(db, appId);
  assertConversationMember(db, conversationId, viewerId);
  const manifest = assertAppUsable(db, app, conversationId);
  requirePermission(manifest, "storage");
  return app;
}

export function storageGet(
  db: Db,
  viewerId: number,
  appId: string,
  conversationId: number,
  key: string,
): { value: unknown | null } {
  assertStorageApp(db, appId, conversationId, viewerId);
  validateKey(key);
  const row = db.get<{ value: string }>(
    `SELECT value FROM miniapp_kv WHERE app_id = ? AND conversation_id = ? AND key = ?`,
    appId,
    conversationId,
    key,
  );
  if (row === undefined) return { value: null };
  return { value: parseStoredJson(row.value) };
}

export function storageSet(
  db: Db,
  viewerId: number,
  appId: string,
  conversationId: number,
  key: string,
  value: unknown,
  options: { now?: number } = {},
): { ok: true } {
  const now = options.now ?? Date.now();
  assertStorageApp(db, appId, conversationId, viewerId);
  validateKey(key);
  const serialized = JSON.stringify(value);
  if (serialized === undefined) {
    throw new AppError("invalid_value", "Storage value must be JSON serialisable", 400);
  }
  if (Buffer.byteLength(serialized, "utf8") > STORAGE_VALUE_MAX_BYTES) {
    throw new AppError("storage_quota", "Storage values may be at most 8 KB", 409);
  }
  db.transaction(() => {
    const existing = db.get<{ key: string }>(
      `SELECT key FROM miniapp_kv WHERE app_id = ? AND conversation_id = ? AND key = ?`,
      appId,
      conversationId,
      key,
    );
    if (existing === undefined) {
      const count =
        db.get<{ n: number }>(
          `SELECT COUNT(*) AS n FROM miniapp_kv WHERE app_id = ? AND conversation_id = ?`,
          appId,
          conversationId,
        )?.n ?? 0;
      if (count >= STORAGE_KEYS_MAX) {
        throw new AppError(
          "storage_quota",
          `At most ${STORAGE_KEYS_MAX} keys per app per channel`,
          409,
        );
      }
      db.run(
        `INSERT INTO miniapp_kv (app_id, conversation_id, key, value, updated_at)
         VALUES (?, ?, ?, ?, ?)`,
        appId,
        conversationId,
        key,
        serialized,
        now,
      );
    } else {
      db.run(
        `UPDATE miniapp_kv SET value = ?, updated_at = ?
          WHERE app_id = ? AND conversation_id = ? AND key = ?`,
        serialized,
        now,
        appId,
        conversationId,
        key,
      );
    }
    const bytes =
      db.get<{ total: number | null }>(
        `SELECT SUM(LENGTH(CAST(value AS BLOB))) AS total FROM miniapp_kv WHERE app_id = ?`,
        appId,
      )?.total ?? 0;
    db.run(`UPDATE miniapps SET storage_bytes = ? WHERE id = ?`, bytes, appId);
  });
  return { ok: true };
}

/** Balance helper for callers that need the post-mutation figure. */
export function userBalance(db: Db, userId: number, now: number = Date.now()): number {
  return balance(db, userId, now);
}
