/**
 * QR device pairing, client half (`D-35`, `FR-41`; endpoints in `docs/02` §4,
 * server in `src/server/auth/pairing.ts`).
 *
 * The signed-in device mints a 2-minute single-use code and shows it as a QR.
 * The new device opens `/pair/<code>`, registers once (`open`) and keeps the
 * returned `deviceSecret` in memory; the owner approves or denies; the new
 * device claims its session.
 *
 * Wire shapes:
 * - `POST /api/pairing` → `{ code, url, expiresAt }`
 * - `POST /api/pairing/:code/open` → `{ deviceSecret, expiresAt }`
 * - `GET  /api/pairing/:code/status` (header `x-pairing-secret`) → `{ status, expiresAt }`
 * - `GET  /api/pairing/:code` → `{ status, expiresAt, requester: { deviceLabel, ipMasked, requestedAt } | null }`
 * - `POST /api/pairing/:code/approve|deny` → `{ status }`
 * - `POST /api/pairing/:code/claim` (header `x-pairing-secret`) → `{ user }` + session cookie
 *
 * The secret travels in a header, never in a URL, so it stays out of access
 * logs and `Referer`.
 */
import { request } from "../api";

/** Server truth (`src/server/auth/pairing.ts`): `claimed` means the device took its session. */
export type PairingStatus = "pending" | "approved" | "claimed" | "denied" | "expired";

/** `FR-41`: two minutes when the server does not say otherwise. */
export const PAIRING_TTL_MS = 2 * 60 * 1000;

const SECRET_HEADER = "x-pairing-secret";

export interface PairingOffer {
  code: string;
  /** Absolute URL for the QR payload. */
  url: string;
  expiresAt: number;
}

export interface PairingOpen {
  deviceSecret: string;
  expiresAt: number;
}

export interface PairingRequester {
  deviceLabel: string;
  ipMasked: string | null;
  requestedAt: number;
}

/** The owner's view, flattened from `{ status, requester }`. */
export interface PairingView {
  status: PairingStatus;
  expiresAt: number;
  deviceLabel: string | null;
  ipMasked: string | null;
  requestedAt: number | null;
}

export interface PairingStatusResult {
  status: PairingStatus;
  expiresAt: number;
}

interface RawStatus {
  status?: unknown;
  expiresAt?: unknown;
}

function normaliseStatus(value: unknown): PairingStatus {
  if (value === "approved") return "approved";
  if (value === "claimed") return "claimed";
  if (value === "denied") return "denied";
  if (value === "expired") return "expired";
  return "pending";
}

function expiryOf(body: RawStatus): number {
  return typeof body.expiresAt === "number" ? body.expiresAt : Date.now() + PAIRING_TTL_MS;
}

/** Mints a code on the signed-in device. */
export async function mintPairing(signal?: AbortSignal): Promise<PairingOffer> {
  const body = await request<{ code: string; url: string; expiresAt: number }>("/api/pairing", {
    method: "POST",
    signal,
  });
  return {
    code: body.code,
    url: body.url,
    expiresAt: typeof body.expiresAt === "number" ? body.expiresAt : Date.now() + PAIRING_TTL_MS,
  };
}

/** Registers the new device against the code; the secret is the claim key. */
export async function openPairing(code: string, signal?: AbortSignal): Promise<PairingOpen> {
  const body = await request<{ deviceSecret: string; expiresAt: number }>(
    `/api/pairing/${encodeURIComponent(code)}/open`,
    { method: "POST", signal, allowUnauthorized: true },
  );
  return { deviceSecret: body.deviceSecret, expiresAt: expiryOf(body) };
}

/** The new device's poll. */
export async function pairingStatus(
  code: string,
  deviceSecret: string,
  signal?: AbortSignal,
): Promise<PairingStatusResult> {
  const body = await request<RawStatus>(`/api/pairing/${encodeURIComponent(code)}/status`, {
    signal,
    allowUnauthorized: true,
    headers: { [SECRET_HEADER]: deviceSecret },
  });
  return { status: normaliseStatus(body.status), expiresAt: expiryOf(body) };
}

/** The owner's poll: who is asking, once the new device has opened the code. */
export async function ownerPairing(code: string, signal?: AbortSignal): Promise<PairingView> {
  const body = await request<{
    status?: unknown;
    expiresAt?: number;
    requester?: PairingRequester | null;
  }>(`/api/pairing/${encodeURIComponent(code)}`, { signal });
  return {
    status: normaliseStatus(body.status),
    expiresAt: expiryOf(body),
    deviceLabel: body.requester?.deviceLabel ?? null,
    ipMasked: body.requester?.ipMasked ?? null,
    requestedAt: body.requester?.requestedAt ?? null,
  };
}

/** Approve or deny; the server answers with the request's new status. */
export async function decidePairing(
  code: string,
  decision: "approve" | "deny",
): Promise<PairingStatus> {
  const body = await request<RawStatus>(
    `/api/pairing/${encodeURIComponent(code)}/${decision}`,
    { method: "POST" },
  );
  return normaliseStatus(body.status);
}

/** Single use: the new device trades its secret for a normal session cookie. */
export async function claimPairing(code: string, deviceSecret: string): Promise<void> {
  await request<unknown>(`/api/pairing/${encodeURIComponent(code)}/claim`, {
    method: "POST",
    allowUnauthorized: true,
    headers: { [SECRET_HEADER]: deviceSecret },
  });
}
