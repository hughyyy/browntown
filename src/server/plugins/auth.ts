/**
 * Owner: AUTH — `src/server/auth/**`, `src/server/users/**`,
 * `src/server/sessions/**`, `src/server/cli/**`.
 *
 * Implements: FR-1, FR-2, FR-3, FR-5, FR-6, FR-7, FR-8, FR-39, NFR-12.
 * Registered with prefix `/api`; the routes are:
 *
 *   POST   /auth/login            POST   /auth/logout
 *   POST   /invites/:code/accept  POST   /invites              (admin)
 *   GET    /me                    PATCH  /me
 *   POST   /me/avatar             POST   /me/password
 *   GET    /users?q=              GET    /users/:id
 *   GET    /users/:id/avatar
 *   GET    /sessions              DELETE /sessions/:id
 *
 * `POST /me/password` and `GET /users/:id/avatar` are not in the W0 route table:
 * without them `FR-3` (change your own password, which must revoke every other
 * session) and `FR-5`/`FR-7` (show an avatar) have no server path. Both live here
 * because the avatar key belongs to the account, not to an attachment.
 */
import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import { z } from "zod";
import { clearSessionCookie, setSessionCookie } from "../auth/cookie.js";
import { caller, originGuard, requireAdmin, requireUser } from "../auth/guard.js";
import {
  INVITE_CODE_MAX_LENGTH,
  acceptInvite,
  hashInviteCode,
  inviteUrl,
  mintInvite,
} from "../auth/invites.js";
import {
  claimPairingRequest,
  createPairingRequest,
  decidePairingRequest,
  openPairingRequest,
  pairingStatusForDevice,
  pairingUrl,
  pairingViewForOwner,
} from "../auth/pairing.js";
import {
  PASSWORD_MAX_LENGTH,
  hashPassword,
  verifyDecoy,
  verifyPassword,
} from "../auth/password.js";
import { AppError } from "../errors.js";
import { ImageRejectedError, type StoredImage } from "../media/storage.js";
import { emitEvent } from "../observability/events.js";
import { appendAudit } from "../admin/audit.js";
import adminRoutes from "../admin/routes.js";
import { TokenKeyError } from "../providers/crypto.js";
import {
  createProviderService,
  isFunctionName,
  isFunctionProvider,
  isProviderName,
} from "../providers/service.js";
import type { Hub } from "../realtime/hub.js";
import { createSessionService } from "../sessions/service.js";
import { deleteAvatarFiles } from "../users/avatar.js";
import { changeHandle, changeHandleAsAdmin } from "../users/handles.js";
import {
  DIRECTORY_RESULT_LIMIT,
  createUserService,
  normalizeHandle,
  presenceOf,
} from "../users/service.js";

/** `FR-5`: the client crops to a square, the server refuses anything larger. */
const MAX_AVATAR_BYTES = 5 * 1024 * 1024;

const WRONG_CREDENTIALS = "Wrong handle or password.";

const loginBody = z.strictObject({
  handle: z.string().min(1).max(64),
  password: z.string().max(PASSWORD_MAX_LENGTH),
});

const acceptBody = z.strictObject({
  handle: z.string().max(64).optional(),
  password: z.string().max(PASSWORD_MAX_LENGTH),
});

const patchBody = z.strictObject({
  displayName: z.string().max(200).optional(),
  statusText: z.string().max(1000).nullable().optional(),
  theme: z.string().max(64).nullable().optional(),
  themeMode: z.enum(["light", "dark", "system"]).optional(),
  transcriptMode: z.enum(["on-play", "below", "hidden"]).optional(),
});

const passwordBody = z.strictObject({
  currentPassword: z.string().min(1).max(PASSWORD_MAX_LENGTH),
  newPassword: z.string().max(PASSWORD_MAX_LENGTH),
});

const idParams = z.object({ id: z.coerce.number().int().positive() });
const codeParams = z.object({ code: z.string().min(1).max(INVITE_CODE_MAX_LENGTH) });
const directoryQuery = z.object({ q: z.string().max(64).optional() });
const pairingCodeParams = z.object({ code: z.string().min(1).max(100) });
const handleBody = z.strictObject({ handle: z.string().min(1).max(64) });
const providerParams = z.object({ provider: z.string().min(1).max(32) });
const functionParams = z.object({ function: z.string().min(1).max(32) });
const providerTokenBody = z.strictObject({ token: z.string().min(1).max(4096) });
const functionBody = z.strictObject({
  provider: z.string().min(1).max(32),
  model: z.string().max(200).nullable().optional(),
  voice: z.string().max(100).nullable().optional(),
});

/** The device secret travels in a header, so it never lands in a URL or a log. */
function pairingSecretOf(request: FastifyRequest): string | null {
  const header = request.headers["x-pairing-secret"];
  if (typeof header !== "string") return null;
  const trimmed = header.trim();
  return trimmed === "" ? null : trimmed;
}

function userAgentOf(request: FastifyRequest): string | null {
  return request.headers["user-agent"] ?? null;
}

/** Sends the revoke frame first so the device can update, then drops it. */
function endSession(hub: Hub, userId: number, sessionId: number): void {
  hub.toUser(userId, { t: "session.revoked", sessionId });
  hub.dropSession(sessionId);
}

const authPlugin: FastifyPluginAsync = async (app) => {
  const users = createUserService(app.db);
  const sessions = createSessionService(app.db);
  const providers = createProviderService(app.db, { tokenKey: app.config.tokenEncKey });

  // The console's own routes live in their own module; registered here so the
  // `/api` prefix and the Origin guard apply without touching `app.ts`.
  await app.register(adminRoutes);

  app.addHook("onRequest", originGuard);

  // 10 attempts per 15 minutes per handle and IP (`docs/02` §8). The key needs
  // the body, so the limiter runs as a preHandler rather than onRequest.
  const loginRateLimit = {
    max: 10,
    timeWindow: "15 minutes",
    hook: "preHandler" as const,
    keyGenerator(request: FastifyRequest) {
      const body: unknown = request.body;
      const handle =
        typeof body === "object" &&
        body !== null &&
        "handle" in body &&
        typeof body.handle === "string"
          ? body.handle.trim().toLowerCase()
          : "";
      return `login:${handle}|${request.ip}`;
    },
    // The plugin throws the builder's return value, so it must be an `AppError`
    // for the app's error handler to answer 429 with the usual body shape.
    errorResponseBuilder() {
      return new AppError("rate_limited", "Too many login attempts. Try again in 15 minutes.", 429);
    },
  };

  // A public endpoint that burns an argon2 hash per request gets its own cap.
  const acceptRateLimit = {
    max: 20,
    timeWindow: "15 minutes",
    hook: "preHandler" as const,
    errorResponseBuilder() {
      return new AppError("rate_limited", "Too many invite attempts. Try again in 15 minutes.", 429);
    },
  };

  app.post("/auth/login", { config: { rateLimit: loginRateLimit } }, async (request, reply) => {
    const body = loginBody.parse(request.body);
    const handle = normalizeHandle(body.handle);
    const account = users.getByHandle(handle);

    if (account === undefined || !account.isActive) {
      // Same work, same message: the response must not reveal which handles exist.
      await verifyDecoy(body.password);
      emitEvent(
        app.log,
        "auth.login.failed",
        { handle, reason: account === undefined ? "unknown_handle" : "inactive_account" },
        "warn",
      );
      throw new AppError("invalid_credentials", WRONG_CREDENTIALS, 401);
    }
    if (!(await verifyPassword(account.passwordHash, body.password))) {
      emitEvent(app.log, "auth.login.failed", { handle, reason: "wrong_password" }, "warn");
      throw new AppError("invalid_credentials", WRONG_CREDENTIALS, 401);
    }

    const { token, session } = sessions.create(account.id, userAgentOf(request));
    setSessionCookie(reply, app.config, token);
    emitEvent(app.log, "auth.login.success", {
      handle: account.handle,
      userId: account.id,
      sessionId: session.id,
    });
    // Creating the session also stamps `last_seen_at`; report the fresh row.
    const current = users.getAccount(account.id) ?? account;
    return { user: users.toProfile(current, presenceOf(app, current.id)) };
  });

  app.post("/auth/logout", { preHandler: requireUser }, async (request, reply) => {
    const current = caller(request);
    sessions.revoke(current.sessionId, current.id);
    endSession(app.hub, current.id, current.sessionId);
    emitEvent(app.log, "auth.logout", { userId: current.id, sessionId: current.sessionId });
    clearSessionCookie(reply, app.config);
    return reply.code(204).send();
  });

  // The code is part of the URL, and Fastify's access log prints the URL. A
  // route-level log level keeps the invite code out of the logs (the constraint
  // is absolute: never log invite codes), at the cost of this route's own
  // request/response lines.
  app.post(
    "/invites/:code/accept",
    { config: { rateLimit: acceptRateLimit }, logLevel: "warn" },
    async (request, reply) => {
      const { code } = codeParams.parse(request.params);
      const body = acceptBody.parse(request.body);
      const accepted = await acceptInvite(app.db, {
        code,
        handle: body.handle,
        password: body.password,
        userAgent: userAgentOf(request),
      });
      emitEvent(app.log, "invite.redeemed", {
        inviteId: hashInviteCode(code).slice(0, 12),
        targeted: accepted.targeted,
        userId: accepted.account.id,
      });
      emitEvent(app.log, "auth.register", {
        userId: accepted.account.id,
        handle: accepted.account.handle,
        targeted: accepted.targeted,
      });
      // A targeted invite changed that account's password, so its other
      // devices were signed out in the same transaction; drop their sockets too.
      for (const sessionId of accepted.revokedSessionIds) {
        emitEvent(app.log, "session.revoked", {
          userId: accepted.account.id,
          sessionId,
          reason: "invite_redeemed",
        });
        endSession(app.hub, accepted.account.id, sessionId);
      }
      setSessionCookie(reply, app.config, accepted.token);
      return {
        user: users.toProfile(accepted.account, presenceOf(app, accepted.account.id)),
      };
    },
  );

  app.post("/invites", { preHandler: requireAdmin }, async (request, reply) => {
    const current = caller(request);
    const invite = mintInvite(app.db, { createdBy: current.id });
    emitEvent(app.log, "invite.created", {
      targeted: false,
      inviteId: hashInviteCode(invite.code).slice(0, 12),
      by: current.id,
      expiresAt: invite.expiresAt,
    });
    appendAudit(app.db, {
      actorId: current.id,
      action: "invite.create",
      target: `invite:${hashInviteCode(invite.code).slice(0, 12)}`,
      detail: JSON.stringify({ expiresAt: invite.expiresAt }),
      ip: request.ip,
    });
    reply.code(201);
    return {
      invite: {
        code: invite.code,
        url: inviteUrl(app.config.publicOrigin, invite.code),
        expiresAt: invite.expiresAt,
      },
    };
  });


  // --- QR device pairing (`D-35`, `FR-41`) ---------------------------------
  // The pairing code is part of the URL and Fastify's access log prints the
  // URL, so these routes log at `warn`, the same rule as invite codes.
  app.post("/pairing", { preHandler: requireUser, logLevel: "warn" }, async (request, reply) => {
    const current = caller(request);
    const pairing = createPairingRequest(app.db, { userId: current.id });
    emitEvent(app.log, "pairing.code_minted", {
      userId: current.id,
      expiresAt: pairing.expiresAt,
    });
    reply.code(201);
    return {
      code: pairing.code,
      url: pairingUrl(app.config.publicOrigin, pairing.code),
      expiresAt: pairing.expiresAt,
    };
  });

  app.post("/pairing/:code/open", { logLevel: "warn" }, async (request) => {
    const { code } = pairingCodeParams.parse(request.params);
    const opened = openPairingRequest(app.db, {
      code,
      userAgent: userAgentOf(request),
      ip: request.ip,
    });
    emitEvent(app.log, "pairing.opened", { ip: request.ip, expiresAt: opened.expiresAt });
    return { deviceSecret: opened.deviceSecret, expiresAt: opened.expiresAt };
  });

  app.get("/pairing/:code/status", { logLevel: "warn" }, async (request) => {
    const { code } = pairingCodeParams.parse(request.params);
    return pairingStatusForDevice(app.db, { code, secret: pairingSecretOf(request) });
  });

  app.get("/pairing/:code", { preHandler: requireUser, logLevel: "warn" }, async (request) => {
    const current = caller(request);
    const { code } = pairingCodeParams.parse(request.params);
    return pairingViewForOwner(app.db, { code, userId: current.id });
  });

  app.post(
    "/pairing/:code/approve",
    { preHandler: requireUser, logLevel: "warn" },
    async (request) => {
      const current = caller(request);
      const { code } = pairingCodeParams.parse(request.params);
      const decided = decidePairingRequest(app.db, {
        code,
        userId: current.id,
        decision: "approve",
      });
      emitEvent(app.log, "pairing.approved", { userId: current.id, status: decided.status });
      return decided;
    },
  );

  app.post("/pairing/:code/deny", { preHandler: requireUser, logLevel: "warn" }, async (request) => {
    const current = caller(request);
    const { code } = pairingCodeParams.parse(request.params);
    const decided = decidePairingRequest(app.db, { code, userId: current.id, decision: "deny" });
    emitEvent(app.log, "pairing.denied", { userId: current.id, status: decided.status });
    return decided;
  });

  app.post("/pairing/:code/claim", { logLevel: "warn" }, async (request, reply) => {
    const { code } = pairingCodeParams.parse(request.params);
    const claimed = claimPairingRequest(app.db, { code, secret: pairingSecretOf(request) });
    emitEvent(app.log, "pairing.claimed", { userId: claimed.account.id });
    setSessionCookie(reply, app.config, claimed.token);
    return { user: users.toProfile(claimed.account, presenceOf(app, claimed.account.id)) };
  });

  app.get("/me", { preHandler: requireUser }, async (request) => {
    const current = caller(request);
    const account = users.getAccount(current.id);
    if (account === undefined) throw new AppError("unauthenticated", "Sign in to continue.", 401);
    return { user: users.toProfile(account, presenceOf(app, account.id)) };
  });

  app.patch("/me", { preHandler: requireUser }, async (request) => {
    const current = caller(request);
    const body = patchBody.parse(request.body);
    const account = users.updateProfile(current.id, {
      displayName: body.displayName,
      statusText: body.statusText,
      theme: body.theme,
      themeMode: body.themeMode,
      transcriptMode: body.transcriptMode,
    });
    const fields = Object.keys(body);
    if (fields.length > 0) {
      emitEvent(app.log, "user.updated", {
        userId: current.id,
        fields: fields.join(","),
        by: "self",
      });
    }
    return { user: users.toProfile(account, presenceOf(app, account.id)) };
  });

  app.post("/me/onboarded", { preHandler: requireUser }, async (request, reply) => {
    users.setOnboarded(caller(request).id);
    return reply.code(204).send();
  });

  app.post("/me/handle", { preHandler: requireUser }, async (request, reply) => {
    const current = caller(request);
    const body = handleBody.parse(request.body);
    const result = changeHandle(app.db, { userId: current.id, handle: body.handle });
    if (!result.changed) {
      // `retryAfter` is whole seconds, in the body for the SPA and in the
      // standard header for anything in front of it.
      reply.header("retry-after", result.retryAfter);
      return reply.code(429).send({
        error: {
          code: "handle_cooldown",
          message: "Handles can change once every 48 hours.",
          retryAfter: result.retryAfter,
        },
      });
    }
    emitEvent(app.log, "user.updated", { userId: current.id, fields: "handle", by: "self" });
    return { user: users.toProfile(result.account, presenceOf(app, result.account.id)) };
  });

  app.post("/me/password", { preHandler: requireUser }, async (request, reply) => {
    const current = caller(request);
    const body = passwordBody.parse(request.body);
    const account = users.getAccount(current.id);
    if (account === undefined) throw new AppError("unauthenticated", "Sign in to continue.", 401);
    if (!(await verifyPassword(account.passwordHash, body.currentPassword))) {
      throw new AppError("invalid_password", "The current password is wrong.", 400);
    }
    const passwordHash = await hashPassword(body.newPassword);
    users.setPasswordHash(account.id, passwordHash);
    // `FR-39`: a password change signs every other device out.
    const revoked = sessions.revokeOthers(account.id, current.sessionId);
    for (const sessionId of revoked) {
      emitEvent(app.log, "session.revoked", {
        userId: account.id,
        sessionId,
        reason: "password_change",
      });
      endSession(app.hub, account.id, sessionId);
    }
    emitEvent(app.log, "auth.password_change", {
      userId: account.id,
      revokedSessions: revoked.length,
    });
    return reply.code(204).send();
  });

  app.post("/me/avatar", { preHandler: requireUser }, async (request) => {
    const current = caller(request);
    if (!request.isMultipart()) {
      throw new AppError(
        "unsupported_media_type",
        "Send multipart/form-data with an image file.",
        415,
      );
    }
    const file = await request.file({
      limits: { fileSize: MAX_AVATAR_BYTES, files: 1 },
      throwFileSizeLimit: false,
    });
    if (file === undefined) throw new AppError("validation", "No file in the request.", 400);
    const buffer = await file.toBuffer();
    if (file.file.truncated) {
      throw new AppError("payload_too_large", "Avatars must be 5 MB or smaller.", 413);
    }
    if (buffer.length === 0) throw new AppError("validation", "The file is empty.", 400);

    let stored: StoredImage;
    try {
      stored = await app.media.putImage(buffer, "avatar");
    } catch (error) {
      if (error instanceof ImageRejectedError) {
        throw new AppError("unsupported_image", "That file is not an image.", 415);
      }
      throw error;
    }

    const previous = users.getAccount(current.id)?.avatarKey ?? null;
    users.setAvatarKey(current.id, stored.key);
    if (previous !== null) await deleteAvatarFiles(app.config.mediaDir, previous);

    const account = users.getAccount(current.id);
    if (account === undefined) throw new AppError("unauthenticated", "Sign in to continue.", 401);
    return { user: users.toProfile(account, presenceOf(app, account.id)) };
  });

  app.get("/users", { preHandler: requireUser }, async (request) => {
    const current = caller(request);
    const query = directoryQuery.parse(request.query);
    const accounts = users.search(query.q ?? "", current.id, DIRECTORY_RESULT_LIMIT);
    return {
      users: accounts.map((account) => ({
        ...users.toPublic(account, presenceOf(app, account.id)),
        // Agents are labelled so the client can mark them (`D-41`).
        kind: account.kind,
      })),
    };
  });

  app.get("/users/:id", { preHandler: requireUser }, async (request) => {
    const current = caller(request);
    const { id } = idParams.parse(request.params);
    const account = users.getAccount(id);
    if (
      account === undefined ||
      !account.isActive ||
      !users.visibleTo(current.id, account)
    ) {
      throw new AppError("not_found", "No such user.", 404);
    }
    return {
      user: { ...users.toPublic(account, presenceOf(app, account.id)), kind: account.kind },
    };
  });

  app.get("/users/:id/avatar", { preHandler: requireUser }, async (request, reply) => {
    const { id } = idParams.parse(request.params);
    const account = users.getAccount(id);
    if (account === undefined || !account.isActive || account.avatarKey === null) {
      throw new AppError("not_found", "No avatar.", 404);
    }
    const media = await app.media.openMedia(account.avatarKey);
    if (media === null) throw new AppError("not_found", "No avatar.", 404);
    reply
      .header("cache-control", "private, no-cache")
      .header("content-type", media.mime)
      .header("content-length", media.size);
    return reply.send(media.stream);
  });

  app.get("/sessions", { preHandler: requireUser }, async (request) => {
    const current = caller(request);
    return {
      sessions: sessions.list(current.id).map((session) => sessions.toInfo(session, current.sessionId)),
    };
  });

  app.delete("/sessions/:id", { preHandler: requireUser }, async (request, reply) => {
    const current = caller(request);
    const { id } = idParams.parse(request.params);
    if (!sessions.revoke(id, current.id)) {
      throw new AppError("not_found", "No such session.", 404);
    }
    emitEvent(app.log, "session.revoked", {
      userId: current.id,
      sessionId: id,
      reason: "user_revoked",
      current: id === current.sessionId,
    });
    endSession(app.hub, current.id, id);
    if (id === current.sessionId) clearSessionCookie(reply, app.config);
    return reply.code(204).send();
  });

  // `FR-43`: an admin may rename any account, without the 48-hour cooldown or a
  // reservation standing in the way. The handle still has to be free.
  app.patch("/admin/users/:id/handle", { preHandler: requireAdmin }, async (request) => {
    const { id } = idParams.parse(request.params);
    const body = handleBody.parse(request.body);
    const before = users.getAccount(id)?.handle ?? null;
    const account = changeHandleAsAdmin(app.db, { userId: id, handle: body.handle });
    if (before !== null && before !== account.handle) {
      emitEvent(app.log, "user.updated", {
        userId: id,
        fields: "handle",
        by: caller(request).id,
      });
      appendAudit(app.db, {
        actorId: caller(request).id,
        action: "user.handle",
        target: `@${before}`,
        detail: JSON.stringify({ from: before, to: account.handle }),
        ip: request.ip,
      });
    }
    return { user: users.toPublic(account, presenceOf(app, account.id)) };
  });
  // `FR-52a` / `D-44`: the provider registry. Tokens are write-only (`D-50`);
  // the lists are returned exactly as `ProviderStatus[]` / `FunctionSetting[]`.
  app.get("/admin/providers", { preHandler: requireAdmin }, async () => providers.listProviders());

  app.put("/admin/providers/:provider", { preHandler: requireAdmin }, async (request) => {
    const { provider: raw } = providerParams.parse(request.params);
    const name = raw.trim().toLowerCase();
    if (!isProviderName(name)) {
      throw new AppError("invalid_provider", `Unknown provider "${raw}".`, 400);
    }
    const body = providerTokenBody.parse(request.body);
    try {
      const status = providers.setProviderToken(name, body.token);
      emitEvent(app.log, "provider.token_set", { provider: name, last4: status.last4 });
      appendAudit(app.db, {
        actorId: caller(request).id,
        action: "provider.token.set",
        target: `provider:${name}`,
        detail: JSON.stringify({ last4: status.last4 }),
        ip: request.ip,
      });
      return status;
    } catch (error) {
      if (error instanceof TokenKeyError) {
        throw new AppError(
          "token_encryption_unavailable",
          "Provider tokens cannot be stored: TOKEN_ENC_KEY is not configured.",
          503,
        );
      }
      throw error;
    }
  });

  app.delete("/admin/providers/:provider", { preHandler: requireAdmin }, async (request, reply) => {
    const { provider: raw } = providerParams.parse(request.params);
    const name = raw.trim().toLowerCase();
    if (!isProviderName(name)) {
      throw new AppError("invalid_provider", `Unknown provider "${raw}".`, 400);
    }
    const last4 = providers.listProviders().find((entry) => entry.provider === name)?.last4 ?? null;
    const removed = providers.removeProviderToken(name);
    emitEvent(app.log, "provider.token_removed", { provider: name, last4, removed });
    appendAudit(app.db, {
      actorId: caller(request).id,
      action: "provider.token.delete",
      target: `provider:${name}`,
      detail: JSON.stringify({ removed }),
      ip: request.ip,
    });
    return reply.code(204).send();
  });

  app.get("/admin/functions", { preHandler: requireAdmin }, async () => providers.listFunctions());

  app.put("/admin/functions/:function", { preHandler: requireAdmin }, async (request) => {
    const { function: raw } = functionParams.parse(request.params);
    const name = raw.trim().toLowerCase();
    if (!isFunctionName(name)) {
      throw new AppError("invalid_function", `Unknown function "${raw}".`, 400);
    }
    const body = functionBody.parse(request.body);
    const provider = body.provider.trim().toLowerCase();
    if (!isFunctionProvider(provider)) {
      throw new AppError("invalid_provider", `Unknown provider "${body.provider}".`, 400);
    }
    const setting = providers.setFunction(name, { provider, model: body.model, voice: body.voice });
    emitEvent(app.log, "function.changed", {
      function: name,
      provider: setting.provider,
      model: setting.model,
      voice: setting.voice,
    });
    appendAudit(app.db, {
      actorId: caller(request).id,
      action: "function.set",
      target: `function:${name}`,
      detail: JSON.stringify(setting),
      ip: request.ip,
    });
    return setting;
  });

};

export default authPlugin;
