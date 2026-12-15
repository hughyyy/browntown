/**
 * The admin audit log (`D-49`, `D-54`): an append-only row per admin mutation.
 *
 * Every mutation route writes one row with the action, a human target (`@ada`,
 * `invite:<prefix>`, `provider:xai`, `function:tts`), an optional JSON `detail`
 * that never carries a secret (`D-50`), and the caller's network — masked, like
 * the pairing display, because the console only needs "from where" and a raw
 * address is not worth keeping.
 */
import { maskIp } from "../auth/pairing.js";
import type { Db } from "../db.js";

export interface AuditInput {
  actorId: number;
  action: string;
  target: string | null;
  /** JSON text with the non-secret specifics; never a token or a password. */
  detail?: string | null;
  ip: string | null;
  now?: number;
}

export interface AuditEntry {
  id: number;
  actorId: number;
  actorHandle: string | null;
  action: string;
  target: string | null;
  detail: string | null;
  ip: string | null;
  at: number;
}

interface AuditRow {
  id: number;
  actor_id: number;
  actor_handle: string | null;
  action: string;
  target: string | null;
  detail: string | null;
  ip: string | null;
  at: number;
}

export function appendAudit(db: Db, input: AuditInput): void {
  db.run(
    `INSERT INTO admin_audit (actor_id, action, target, detail, ip, at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    input.actorId,
    input.action,
    input.target,
    input.detail ?? null,
    maskIp(input.ip),
    input.now ?? Date.now(),
  );
}

/** Newest first. `before` is the `at` of the last row of the previous page. */
export function listAudit(
  db: Db,
  options: { limit: number; before?: number },
): AuditEntry[] {
  const rows =
    options.before === undefined
      ? db.all<AuditRow>(
          `SELECT a.id, a.actor_id, u.handle AS actor_handle, a.action, a.target, a.detail, a.ip, a.at
             FROM admin_audit a
             LEFT JOIN users u ON u.id = a.actor_id
            ORDER BY a.at DESC, a.id DESC
            LIMIT ?`,
          options.limit,
        )
      : db.all<AuditRow>(
          `SELECT a.id, a.actor_id, u.handle AS actor_handle, a.action, a.target, a.detail, a.ip, a.at
             FROM admin_audit a
             LEFT JOIN users u ON u.id = a.actor_id
            WHERE a.at < ?
            ORDER BY a.at DESC, a.id DESC
            LIMIT ?`,
          options.before,
          options.limit,
        );
  return rows.map((row) => ({
    id: row.id,
    actorId: row.actor_id,
    actorHandle: row.actor_handle,
    action: row.action,
    target: row.target,
    detail: row.detail,
    ip: row.ip,
    at: row.at,
  }));
}
