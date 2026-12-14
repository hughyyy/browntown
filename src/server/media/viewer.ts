/**
 * The per-user rate-limit key for the media and GIF routes.
 *
 * Authentication is AUTH's: the plugin installs `originGuard` + `requireUser`
 * (`src/server/auth/guard.ts`) and handlers read `caller(request)`. The limiter
 * runs before the handler, so it cannot see the resolved user; this turns the
 * same `bt_session` cookie into a stable bucket name and stores only the token's
 * hash, never the token.
 */
import type { FastifyRequest } from "fastify";
import { SESSION_COOKIE, readSessionToken } from "../auth/cookie.js";
import { hashSessionToken } from "../sessions/service.js";

export function rateLimitKey(request: FastifyRequest): string {
  const token = readSessionToken(request.cookies[SESSION_COOKIE]);
  return token === null ? `ip:${request.ip}` : `session:${hashSessionToken(token)}`;
}
