/**
 * Single-use account invites (`D-22`, `FR-1`, `NFR-12`).
 *
 * The code is 256 bits of randomness. Only its SHA-256 is stored, so the
 * database cannot mint a working invite link. Redemption claims the row with a
 * conditional `UPDATE ... WHERE used_at IS NULL`, which makes single use an
 * atomic fact even if two requests race.
 *
 * An invite either targets an existing account (`user_id`) or not:
 *
 * - targeted — `admin:create --handle` (the account it just created) and
 *   `admin:create --reset-password` (an existing account). Redeeming it sets
 *   that account's password, reactivates it, revokes its other sessions and
 *   signs it in. The supplied handle is ignored.
 * - untargeted — `POST /invites`. The person chooses the handle and password
 *   and a new account is created.
 */
import { createHash, randomBytes } from "node:crypto";
import type { Db } from "../db.js";
import { AppError } from "../errors.js";
import { createSessionService } from "../sessions/service.js";
import {
  createUserService,
  handleProblem,
  normalizeHandle,
  type Account,
} from "../users/service.js";
import { hashPassword } from "./password.js";

export const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const INVITE_CODE_MAX_LENGTH = 100;

const SECRET_BYTES = 32;

export function hashInviteCode(code: string): string {
  return createHash("sha256").update(code, "utf8").digest("hex");
}

export function inviteUrl(publicOrigin: string, code: string): string {
  return `${publicOrigin.replace(/\/+$/, "")}/invite/${code}`;
}

function invalidInvite(): AppError {
  return new AppError("invalid_invite", "This invite link is not valid or has expired.", 400);
}

export interface MintInviteInput {
  createdBy: number;
  /** When set, redeeming the invite sets this account's password instead of creating one. */
  userId?: number;
  now?: number;
}

export interface MintedInvite {
  code: string;
  expiresAt: number;
}

export function mintInvite(db: Db, input: MintInviteInput): MintedInvite {
  const now = input.now ?? Date.now();
  const expiresAt = now + INVITE_TTL_MS;
  const code = randomBytes(SECRET_BYTES).toString("base64url");
  db.run(
    `INSERT INTO invites (code_hash, user_id, created_by, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?)`,
    hashInviteCode(code),
    input.userId ?? null,
    input.createdBy,
    now,
    expiresAt,
  );
  return { code, expiresAt };
}

interface InviteRow {
  code_hash: string;
  user_id: number | null;
  created_by: number;
  created_at: number;
  expires_at: number;
  used_by: number | null;
  used_at: number | null;
  revoked_at: number | null;
}

/** Conditional claim: throws when the invite was used in the meantime. */
function claimInvite(db: Db, codeHash: string, usedBy: number, now: number): void {
  const result = db.run(
    `UPDATE invites SET used_by = ?, used_at = ?
      WHERE code_hash = ? AND used_at IS NULL AND revoked_at IS NULL AND expires_at > ?`,
    usedBy,
    now,
    codeHash,
    now,
  );
  if (result.changes !== 1) throw invalidInvite();
}

export interface AcceptInviteInput {
  code: string;
  password: string;
  /** Used only by an untargeted invite; ignored when the invite names an account. */
  handle?: string;
  userAgent: string | null;
}

export interface AcceptedInvite {
  account: Account;
  token: string;
  /** Sessions revoked because this invite set the account's password (`FR-39`). */
  revokedSessionIds: number[];
  /** True when the invite named an account; false when it created one. */
  targeted: boolean;
}

/**
 * Redeems an invite: hashes the password first (argon2 is async and cannot run
 * inside the synchronous transaction), then claims the invite and writes the
 * password (targeted) or the whole account (untargeted) plus the first session
 * in one transaction.
 */
export async function acceptInvite(
  db: Db,
  input: AcceptInviteInput,
  options: { now?: () => number } = {},
): Promise<AcceptedInvite> {
  const now = options.now ?? Date.now;
  const codeHash = hashInviteCode(input.code);
  const at = now();
  const invite = db.get<InviteRow>(`SELECT * FROM invites WHERE code_hash = ?`, codeHash);
  if (
    invite === undefined ||
    invite.used_at !== null ||
    invite.revoked_at !== null ||
    invite.expires_at <= at
  ) {
    throw invalidInvite();
  }

  const users = createUserService(db, { now });
  const sessions = createSessionService(db, { now });

  if (invite.user_id !== null) {
    const target = users.getAccount(invite.user_id);
    if (target === undefined) throw invalidInvite();
    const passwordHash = await hashPassword(input.password);

    const redeemed = db.transaction(() => {
      claimInvite(db, codeHash, target.id, at);
      users.setPasswordHash(target.id, passwordHash);
      users.setActive(target.id, true);
      // The password changed: every device that was signed in is signed out.
      const revokedSessionIds = sessions.revokeAll(target.id);
      const token = sessions.create(target.id, input.userAgent).token;
      return { token, revokedSessionIds };
    });
    const account = users.getAccount(target.id);
    if (account === undefined) throw invalidInvite();
    return {
      account,
      token: redeemed.token,
      revokedSessionIds: redeemed.revokedSessionIds,
      targeted: true,
    };
  }

  const handle = normalizeHandle(input.handle ?? "");
  if (handle === "") throw new AppError("invalid_handle", "Choose a handle.", 400);
  const problem = handleProblem(handle);
  if (problem !== null) throw new AppError("invalid_handle", problem, 400);
  const passwordHash = await hashPassword(input.password);

  const created = db.transaction(() => {
    const account = users.create({ handle, passwordHash });
    claimInvite(db, codeHash, account.id, at);
    const token = sessions.create(account.id, input.userAgent).token;
    return { account, token };
  });
  // The session write also stamps `last_seen_at`; report the fresh row.
  const account = users.getAccount(created.account.id) ?? created.account;
  return { account, token: created.token, revokedSessionIds: [], targeted: false };
}
