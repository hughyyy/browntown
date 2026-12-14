/**
 * Authentication and CSRF guards for every `/api` route (`docs/02-architecture.md` §8).
 *
 * - `requireUser` resolves the `bt_session` cookie to a live session, attaches
 *   `request.user`, slides the session and refreshes the cookie at most every
 *   five minutes. Revoked, expired and deactivated accounts all answer 401 with
 *   the same body.
 * - `requireAdmin` is `requireUser` plus the admin flag (`FR-36`).
 * - `originGuard` is an `onRequest` hook: a non-GET request that carries an
 *   `Origin` must match `PUBLIC_ORIGIN`. SameSite=Lax is the first line; this is
 *   the second.
 *
 * Other plugins own their own routes, so they must add the hook themselves:
 *
 * ```ts
 * app.addHook("onRequest", originGuard);
 * app.get("/thing", { preHandler: requireUser }, handler);
 * ```
 */
import type { FastifyReply, FastifyRequest } from "fastify";
import { AppError, errorBody } from "../errors.js";
import {
  resolveSession,
  touchSession,
  type SessionUser,
} from "../sessions/service.js";
import { SESSION_COOKIE, readSessionToken, setSessionCookie } from "./cookie.js";

declare module "fastify" {
  interface FastifyRequest {
    /** The signed-in account; set by `requireUser`, absent on public routes. */
    user?: RequestUser;
  }
}

export interface RequestUser extends SessionUser {
  sessionId: number;
}

function unauthenticated(): AppError {
  return new AppError("unauthenticated", "Sign in to continue.", 401);
}

export async function requireUser(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const token = readSessionToken(request.cookies[SESSION_COOKIE]);
  if (token === null) throw unauthenticated();

  const live = resolveSession(request.server.db, token);
  if (live === null) throw unauthenticated();

  request.user = { ...live.user, sessionId: live.session.id };
  if (touchSession(request.server.db, live.session.id)) {
    setSessionCookie(reply, request.server.config, token);
  }
}

export async function requireAdmin(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  await requireUser(request, reply);
  // `requireUser` already answered; the lifecycle stops after this hook.
  if (request.user === undefined) return;
  if (!request.user.isAdmin) {
    throw new AppError("forbidden", "Only admins can do that.", 403);
  }
}

/** The caller of a route that ran `requireUser`; throws rather than assert. */
export function caller(request: FastifyRequest): RequestUser {
  if (request.user === undefined) throw unauthenticated();
  return request.user;
}

export function originsMatch(origin: string, expected: string): boolean {
  try {
    return new URL(origin).origin === new URL(expected).origin;
  } catch {
    return false;
  }
}

export async function originGuard(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  if (request.method === "GET" || request.method === "HEAD" || request.method === "OPTIONS") return;
  const origin = request.headers.origin;
  if (origin === undefined) return;
  if (originsMatch(origin, request.server.config.publicOrigin)) return;
  await reply.code(403).send(errorBody("origin_mismatch", "Cross-origin request refused."));
}
