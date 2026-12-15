/**
 * Admin-console view types. The shared `ProviderStatus` / `FunctionSetting`
 * types live in `src/shared/types.ts`; these are the extra rows the console
 * lists, normalised from the admin endpoints so a missing optional field cannot
 * blank a screen.
 */

export interface AdminUser {
  id: number;
  handle: string;
  displayName: string;
  avatarUrl: string | null;
  isAdmin: boolean;
  isActive: boolean;
  lastSeenAt: number | null;
}

/** One invite, exactly as `GET /api/admin/invites` describes it. */
export interface AdminInvite {
  /** The first 12 hex characters of the code hash. */
  id: string;
  createdAt: number;
  expiresAt: number;
  usedByHandle: string | null;
  usedAt: number | null;
  revokedAt: number | null;
  targetedHandle: string | null;
}

export interface CreatedInvite {
  code: string | null;
  url: string;
  expiresAt: number;
}

export interface ResetLink {
  url: string;
  expiresAt: number;
}

export interface AdminAuditEntry {
  id: number | string | null;
  at: number | null;
  actor: string | null;
  action: string;
  target: string | null;
  ip: string | null;
}

export interface AdminLogEntry {
  at: number | null;
  level: string;
  message: string;
  /** The original line/object, shown verbatim if it has no known fields. */
  raw: string;
}
