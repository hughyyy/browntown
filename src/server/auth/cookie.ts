/**
 * The session cookie (`docs/02-architecture.md` §8).
 *
 * httpOnly + SameSite=Lax + Secure in production; the value is the raw random
 * token, not a signed payload — the server already stores only its hash, so
 * signing would add a second secret to rotate without adding a check.
 */
import type { FastifyReply } from "fastify";
import type { AppConfig } from "../config.js";
import { SESSION_TTL_MS } from "../sessions/service.js";

export const SESSION_COOKIE = "bt_session";

/** A token is 43 base64url characters; anything longer is not worth a query. */
const MAX_TOKEN_LENGTH = 128;

export function readSessionToken(value: string | undefined): string | null {
  if (typeof value !== "string") return null;
  if (value.length === 0 || value.length > MAX_TOKEN_LENGTH) return null;
  return value;
}

export function setSessionCookie(reply: FastifyReply, config: AppConfig, token: string): void {
  reply.setCookie(SESSION_COOKIE, token, {
    path: "/",
    httpOnly: true,
    sameSite: "lax",
    secure: config.isProduction,
    maxAge: Math.floor(SESSION_TTL_MS / 1000),
  });
}

export function clearSessionCookie(reply: FastifyReply, config: AppConfig): void {
  reply.clearCookie(SESSION_COOKIE, {
    path: "/",
    httpOnly: true,
    sameSite: "lax",
    secure: config.isProduction,
  });
}
