/**
 * QR device pairing (`D-35`, `FR-41`): the signed-in desktop shows a short-lived
 * code; a phone opens the URL, the person approves on the desktop, and the phone
 * claims a normal session.
 *
 * Three secrets, each 256-bit and stored only as SHA-256:
 *
 * - the pairing code (in the URL, 2 minutes),
 * - the device secret (returned once by `open`, sent back in `x-pairing-secret`),
 * - the session token the claim finally creates.
 *
 * The device secret is issued exactly once: a second `open` is a conflict, so a
 * stranger who sees the QR cannot turn it into a session without the code, and
 * a second device cannot take over a pairing that already started.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { Db } from "../db.js";
import { AppError } from "../errors.js";
import { describeDevice } from "../sessions/device.js";
import { createSessionService } from "../sessions/service.js";
import { createUserService, type Account } from "../users/service.js";

/** The whole flow must finish inside this window. */
export const PAIRING_TTL_MS = 2 * 60 * 1000;
/** Codes a user may mint per rolling hour. */
export const PAIRING_REQUESTS_PER_HOUR = 5;

const PAIRING_WINDOW_MS = 60 * 60 * 1000;
const CODE_BYTES = 32;
const SECRET_BYTES = 32;
const unknownDevice = "Unknown device";

/** Stored states plus the derived `expired` (`status` never stores it). */
export type PairingStatus = "pending" | "approved" | "denied" | "claimed" | "expired";

type StoredStatus = "pending" | "approved" | "denied" | "claimed";

interface PairingRow {
  code_hash: string;
  user_id: number;
  created_at: number;
  expires_at: number;
  status: StoredStatus;
  requester_ua: string | null;
  requester_ip: string | null;
  device_label: string | null;
  device_secret_hash: string | null;
  decided_at: number | null;
  claimed_at: number | null;
}

export interface PairingRequester {
  deviceLabel: string;
  ipMasked: string | null;
  requestedAt: number;
}

export interface PairingView {
  status: PairingStatus;
  expiresAt: number;
  /** Null until a device opens the code. */
  requester: PairingRequester | null;
}

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function generateToken(bytes: number): string {
  return randomBytes(bytes).toString("base64url");
}

/** Constant-time comparison of two SHA-256 hex digests. */
function secretMatches(storedHash: string | null, presented: string): boolean {
  if (storedHash === null) return false;
  const expected = Buffer.from(storedHash, "hex");
  const actual = Buffer.from(sha256(presented), "hex");
  if (expected.length !== actual.length) return false;
  return timingSafeEqual(expected, actual);
}

/**
 * `203.0.113.9` → `203.0.113.x`; `2001:db8:1:2:3:4:5:6` → `2001:db8:1:2::`.
 * Only ever shown back to the owner, never persisted unmasked.
 */
export function maskIp(ip: string | null): string | null {
  if (ip === null || ip === "") return null;
  const address = ip.startsWith("::ffff:") ? ip.slice("::ffff:".length) : ip;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(address)) {
    const [a, b, c] = address.split(".");
    return `${a}.${b}.${c}.x`;
  }
  const kept: string[] = [];
  for (const group of address.split(":")) {
    if (group === "") break; // the "::" compression point
    kept.push(group);
    if (kept.length === 4) break;
  }
  return kept.length === 0 ? "::" : `${kept.join(":")}::`;
}

export function pairingUrl(publicOrigin: string, code: string): string {
  return `${publicOrigin.replace(/\/+$/, "")}/pair/${code}`;
}

function deriveStatus(row: PairingRow, now: number): PairingStatus {
  if (row.status === "pending" || row.status === "approved") {
    return row.expires_at <= now ? "expired" : row.status;
  }
  return row.status;
}

function invalidPairing(): AppError {
  return new AppError("invalid_pairing", "This pairing code is not valid.", 400);
}

function expiredPairing(): AppError {
  return new AppError("pairing_expired", "This pairing code has expired.", 400);
}

function conflictPairing(message: string): AppError {
  return new AppError("pairing_conflict", message, 409);
}

function loadRow(db: Db, code: string): PairingRow {
  const row = db.get<PairingRow>(`SELECT * FROM pairing_requests WHERE code_hash = ?`, sha256(code));
  if (row === undefined) throw invalidPairing();
  return row;
}

/** Ownership is checked here; a stranger sees "not found", not "forbidden". */
function loadOwnedRow(db: Db, code: string, userId: number): PairingRow {
  const row = loadRow(db, code);
  if (row.user_id !== userId) throw new AppError("not_found", "No such pairing request.", 404);
  return row;
}

export interface CreatedPairing {
  code: string;
  expiresAt: number;
}

/**
 * Mints a code for `userId`, denying whatever live request the user had: one
 * live code per account. The hourly cap counts every request ever created in
 * the window, so a replaced code still counts against it.
 */
export function createPairingRequest(
  db: Db,
  input: { userId: number; now?: number },
): CreatedPairing {
  const at = input.now ?? Date.now();
  const recent = db.get<{ total: number }>(
    `SELECT COUNT(*) AS total FROM pairing_requests
      WHERE user_id = ? AND created_at > ?`,
    input.userId,
    at - PAIRING_WINDOW_MS,
  );
  if ((recent?.total ?? 0) >= PAIRING_REQUESTS_PER_HOUR) {
    throw new AppError(
      "rate_limited",
      `At most ${PAIRING_REQUESTS_PER_HOUR} pairing codes per hour. Try again later.`,
      429,
    );
  }

  const code = generateToken(CODE_BYTES);
  const expiresAt = at + PAIRING_TTL_MS;
  db.transaction(() => {
    db.run(
      `UPDATE pairing_requests SET status = 'denied', decided_at = ?
        WHERE user_id = ? AND status IN ('pending', 'approved')`,
      at,
      input.userId,
    );
    db.run(
      `INSERT INTO pairing_requests (code_hash, user_id, created_at, expires_at)
       VALUES (?, ?, ?, ?)`,
      sha256(code),
      input.userId,
      at,
      expiresAt,
    );
  });
  return { code, expiresAt };
}

export interface OpenedPairing {
  deviceSecret: string;
  expiresAt: number;
}

/**
 * Records the requesting device once. Re-opening is refused even for the same
 * user agent: a user agent cannot prove it is the same device, and re-issuing
 * the secret would hand the pairing to whoever asks second.
 */
export function openPairingRequest(
  db: Db,
  input: { code: string; userAgent: string | null; ip: string | null; now?: number },
): OpenedPairing {
  const at = input.now ?? Date.now();
  const row = loadRow(db, input.code);
  const status = deriveStatus(row, at);
  if (status === "expired") throw expiredPairing();
  if (status !== "pending") throw conflictPairing("This pairing code is no longer open.");
  if (row.device_secret_hash !== null) {
    throw conflictPairing("This pairing code was already opened on another device.");
  }

  const deviceSecret = generateToken(SECRET_BYTES);
  const update = db.run(
    `UPDATE pairing_requests
        SET requester_ua = ?, requester_ip = ?, device_label = ?, device_secret_hash = ?
      WHERE code_hash = ? AND device_secret_hash IS NULL AND status = 'pending' AND expires_at > ?`,
    input.userAgent,
    maskIp(input.ip),
    describeDevice(input.userAgent) ?? unknownDevice,
    sha256(deviceSecret),
    row.code_hash,
    at,
  );
  if (update.changes !== 1) {
    throw conflictPairing("This pairing code was already opened on another device.");
  }
  return { deviceSecret, expiresAt: row.expires_at };
}

function requireSecret(row: PairingRow, presented: string | null): void {
  if (presented === null || presented === "" || !secretMatches(row.device_secret_hash, presented)) {
    throw new AppError("invalid_pairing_secret", "This device did not open that pairing code.", 401);
  }
}

export interface DevicePairingStatus {
  status: PairingStatus;
  expiresAt: number;
}

export function pairingStatusForDevice(
  db: Db,
  input: { code: string; secret: string | null; now?: number },
): DevicePairingStatus {
  const at = input.now ?? Date.now();
  const row = loadRow(db, input.code);
  requireSecret(row, input.secret);
  return { status: deriveStatus(row, at), expiresAt: row.expires_at };
}

export function pairingViewForOwner(
  db: Db,
  input: { code: string; userId: number; now?: number },
): PairingView {
  const at = input.now ?? Date.now();
  const row = loadOwnedRow(db, input.code, input.userId);
  return {
    status: deriveStatus(row, at),
    expiresAt: row.expires_at,
    requester:
      row.requester_ua === null
        ? null
        : {
            deviceLabel: row.device_label ?? describeDevice(row.requester_ua) ?? unknownDevice,
            ipMasked: row.requester_ip,
            // The schema records when the code was minted; that is the request time.
            requestedAt: row.created_at,
          },
  };
}

export type PairingDecision = "approve" | "deny";

export function decidePairingRequest(
  db: Db,
  input: { code: string; userId: number; decision: PairingDecision; now?: number },
): { status: PairingStatus } {
  const at = input.now ?? Date.now();
  const row = loadOwnedRow(db, input.code, input.userId);
  const status = deriveStatus(row, at);
  if (status === "expired") throw expiredPairing();
  // Approving is a one-way step from `pending`; denying also cancels an
  // approved-but-not-yet-claimed request, so a mistaken approval is recoverable.
  const allowed = input.decision === "approve" ? status === "pending" : status === "pending" || status === "approved";
  if (!allowed) throw conflictPairing("This pairing request is no longer waiting for a decision.");

  const next: StoredStatus = input.decision === "approve" ? "approved" : "denied";
  const update = db.run(
    `UPDATE pairing_requests SET status = ?, decided_at = ?
      WHERE code_hash = ? AND status IN ('pending', 'approved') AND expires_at > ?`,
    next,
    at,
    row.code_hash,
    at,
  );
  if (update.changes !== 1) throw conflictPairing("This pairing request is no longer waiting.");
  return { status: next };
}

export interface ClaimedPairing {
  account: Account;
  token: string;
}

/**
 * The device's one chance to turn an approved request into a session. The
 * conditional update makes a double claim impossible; the session is created in
 * the same transaction, with the user agent recorded at `open`.
 */
export function claimPairingRequest(
  db: Db,
  input: { code: string; secret: string | null; now?: number },
): ClaimedPairing {
  const at = input.now ?? Date.now();
  const row = loadRow(db, input.code);
  requireSecret(row, input.secret);
  const status = deriveStatus(row, at);
  if (status === "expired") throw expiredPairing();
  if (status === "claimed") {
    throw new AppError("pairing_claimed", "This pairing code was already used.", 409);
  }
  if (status !== "approved") {
    throw new AppError(
      "pairing_not_approved",
      "The person signing in has not approved this device yet.",
      409,
    );
  }

  const users = createUserService(db, { now: () => at });
  const account = users.getAccount(row.user_id);
  if (account === undefined || !account.isActive) throw invalidPairing();
  const sessions = createSessionService(db, { now: () => at });

  const token = db.transaction(() => {
    const update = db.run(
      `UPDATE pairing_requests SET status = 'claimed', claimed_at = ?
        WHERE code_hash = ? AND status = 'approved' AND expires_at > ?`,
      at,
      row.code_hash,
      at,
    );
    if (update.changes !== 1) {
      throw new AppError("pairing_claimed", "This pairing code was already used.", 409);
    }
    return sessions.create(account.id, row.requester_ua).token;
  });

  return { account: users.getAccount(account.id) ?? account, token };
}
