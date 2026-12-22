/**
 * Owner: MINI-APPS SERVER — `src/server/miniapps/**`,
 * `src/server/plugins/miniapps.ts` (`FR-64`…`FR-68`, `FR-70`, `NFR-19`,
 * `NFR-20`, `docs/09-miniapps.md` §14).
 *
 * Registered with **no prefix**; declares:
 *   GET    /api/miniapps
 *   GET    /api/miniapps/sessions
 *   POST   /api/miniapps/:id/sessions              (optional launch `input`, ≤1 KB object)
 *   GET    /api/miniapps/sessions/:id
 *   POST   /api/miniapps/sessions/:id/join|stake|state|state/private|actions|settle|complete|cancel
 *   GET    /api/miniapps/:appId/storage
 *   PUT    /api/miniapps/:appId/storage
 *   GET    /api/admin/miniapps
 *   POST   /api/admin/miniapps                      (multipart field `file`)
 *   PATCH  /api/admin/miniapps/:id
 *   DELETE /api/admin/miniapps/:id
 *   GET    /api/admin/miniapps/sessions
 *   POST   /api/admin/miniapps/sessions/:id/cancel
 *   GET    /miniapps/:id/*                          (static bundle)
 *
 * Built-ins are loaded on ready and abandoned sessions are swept every 60 s.
 * Static app files are public (the sandboxed iframe carries no host secrets);
 * disabled apps answer 404 and every path is confined to the app directory.
 */
import { lstatSync, readFileSync } from "node:fs";
import { extname, join, resolve, sep } from "node:path";
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { caller, originGuard, requireAdmin, requireUser } from "../auth/guard.js";
import { AppError } from "../errors.js";
import { loadBuiltins } from "../miniapps/loader.js";
import { MINIAPP_ID_PATTERN } from "../miniapps/manifest.js";
import {
  appendAction,
  cancel,
  completeSession,
  deleteApp,
  getSession,
  installUploaded,
  joinSession,
  listAdminApps,
  listAdminSessions,
  listApps,
  listSessions,
  openSession,
  setPrivateState,
  setState,
  settle,
  stake,
  storageGet,
  storageSet,
  sweepAbandoned,
  updateApp,
} from "../miniapps/service.js";
import {
  MAX_BUNDLE_BYTES,
  resolveBuiltinDir,
  resolveUploadDir,
} from "../miniapps/store.js";

const SWEEP_INTERVAL_MS = 60_000;
const MAX_MULTIPART_BYTES = MAX_BUNDLE_BYTES + 64 * 1024;

const CSP = [
  "default-src 'self' data: blob:",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "connect-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

const MIME_BY_EXTENSION: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

function routeId(value: string): number {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) {
    throw new AppError("not_found", "Not found", 404);
  }
  return id;
}

function clientIp(request: FastifyRequest): string | null {
  return request.ip === "" ? null : request.ip;
}

function decodeSegment(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

function staticNotFound(): AppError {
  return new AppError("not_found", "Not found", 404);
}

const requiredUnknown = z.custom<unknown>(
  (value) => value !== undefined,
  "field is required",
);

const createSessionBody = z.strictObject({
  conversationId: z.number().int().positive(),
  input: z.unknown().optional(),
});

const listAppsQuery = z.object({
  conversationId: z.coerce.number().int().positive().optional(),
});

const sessionsQuery = z.object({
  conversationId: z.coerce.number().int().positive(),
});

const stakeBody = z.strictObject({ amount: z.number() });

const blobBody = z.strictObject({ blob: requiredUnknown });

const actionBody = z.strictObject({
  type: z.string(),
  payload: z.unknown().optional(),
});

const settleBody = z.strictObject({ payouts: requiredUnknown });

const storageQuery = z.object({
  conversationId: z.coerce.number().int().positive(),
  key: z.string(),
});

const storagePutBody = z.strictObject({
  conversationId: z.number().int().positive(),
  key: z.string(),
  value: requiredUnknown,
});

const adminPatchBody = z.strictObject({
  enabled: z.boolean().optional(),
  channelIds: z.array(z.number().int().positive()).optional(),
});

const adminSessionsQuery = z.object({
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

function setStaticHeaders(reply: FastifyReply, mime: string, isHtml: boolean): void {
  reply
    .header("content-type", mime)
    .header("x-content-type-options", "nosniff")
    .header("cache-control", isHtml ? "private, no-cache" : "private, max-age=300")
    // The panel's iframe is sandboxed without allow-same-origin, so its
    // document has an opaque origin: stylesheets, images and module scripts
    // are cross-origin requests. Bundles are public static files, so serve
    // them to any origin instead of Helmet's same-origin defaults.
    .header("access-control-allow-origin", "*")
    .header("cross-origin-resource-policy", "cross-origin");
  if (isHtml) {
    // The panel embeds the bundle in a same-origin sandboxed iframe; the app's
    // own CSP forbids network access, so framing only from this host is safe.
    // Helmet sets X-Frame-Options: DENY globally (app.ts), so override it here.
    reply
      .header("content-security-policy", `${CSP}; frame-ancestors 'self'`)
      .header("x-frame-options", "SAMEORIGIN");
  }
}

const miniappsPlugin: FastifyPluginAsync = async (app) => {
  app.addHook("onRequest", originGuard);

  // --- static bundles ------------------------------------------------------

  app.get<{ Params: { id: string; "*": string } }>(
    "/miniapps/:id/*",
    async (request, reply) => {
      const appId = request.params.id;
      if (!MINIAPP_ID_PATTERN.test(appId)) throw staticNotFound();
      const row = app.db.get<{ id: string; enabled: number; builtin: number }>(
        `SELECT id, enabled, builtin FROM miniapps WHERE id = ?`,
        appId,
      );
      if (row === undefined || row.enabled !== 1) throw staticNotFound();

      const wildcard = request.params["*"] ?? "";
      const rawParts = wildcard.split("/");
      const parts: string[] = [];
      for (const rawPart of rawParts) {
        if (rawPart === "" || rawPart === "." || rawPart === "..") throw staticNotFound();
        const decoded = decodeSegment(rawPart);
        if (
          decoded === null ||
          decoded === "" ||
          decoded === "." ||
          decoded === ".." ||
          decoded.includes("/") ||
          decoded.includes("\\") ||
          decoded.includes("\0")
        ) {
          throw staticNotFound();
        }
        parts.push(decoded);
      }
      if (parts.length === 0) throw staticNotFound();

      const root = resolve(
        row.builtin === 1
          ? join(resolveBuiltinDir(), row.id)
          : join(resolveUploadDir(app.config.mediaDir), row.id),
      );
      const target = resolve(root, ...parts);
      if (target !== root && !target.startsWith(root + sep)) throw staticNotFound();

      let stats;
      try {
        stats = lstatSync(target);
      } catch {
        throw staticNotFound();
      }
      if (!stats.isFile() || stats.isSymbolicLink()) throw staticNotFound();

      const ext = extname(target).toLowerCase();
      const mime = MIME_BY_EXTENSION[ext];
      if (mime === undefined) throw staticNotFound();
      const isHtml = ext === ".html";
      setStaticHeaders(reply, mime, isHtml);
      return reply.send(readFileSync(target));
    },
  );

  // --- mini-app catalogue & sessions --------------------------------------

  app.get("/api/miniapps", { preHandler: requireUser }, async (request) => {
    const current = caller(request);
    const query = listAppsQuery.parse(request.query);
    return {
      apps: listApps(app.db, current.id, query.conversationId),
    };
  });

  app.post<{ Params: { id: string }; Body: unknown }>(
    "/api/miniapps/:id/sessions",
    { preHandler: requireUser },
    async (request, reply) => {
      const current = caller(request);
      const body = createSessionBody.parse(request.body);
      const session = openSession(
        app.db,
        app.hub,
        current.id,
        request.params.id,
        body.conversationId,
        { logger: app.log, input: body.input },
      );
      return reply.code(201).send({ session });
    },
  );

  app.get("/api/miniapps/sessions", { preHandler: requireUser }, async (request) => {
    const current = caller(request);
    const query = sessionsQuery.parse(request.query);
    return {
      sessions: listSessions(app.db, current.id, query.conversationId),
    };
  });

  app.get<{ Params: { id: string } }>(
    "/api/miniapps/sessions/:id",
    { preHandler: requireUser },
    async (request) => {
      const current = caller(request);
      return { session: getSession(app.db, current.id, routeId(request.params.id)) };
    },
  );

  app.post<{ Params: { id: string } }>(
    "/api/miniapps/sessions/:id/join",
    { preHandler: requireUser },
    async (request) => {
      const current = caller(request);
      return {
        session: joinSession(app.db, app.hub, current.id, routeId(request.params.id), {
          logger: app.log,
        }),
      };
    },
  );

  app.post<{ Params: { id: string }; Body: unknown }>(
    "/api/miniapps/sessions/:id/stake",
    { preHandler: requireUser },
    async (request) => {
      const current = caller(request);
      const body = stakeBody.parse(request.body);
      return stake(app.db, app.hub, current.id, routeId(request.params.id), body.amount, {
        logger: app.log,
      });
    },
  );

  app.post<{ Params: { id: string }; Body: unknown }>(
    "/api/miniapps/sessions/:id/state",
    { preHandler: requireUser },
    async (request) => {
      const current = caller(request);
      const body = blobBody.parse(request.body);
      return setState(app.db, app.hub, current.id, routeId(request.params.id), body.blob, {
        logger: app.log,
      });
    },
  );

  app.post<{ Params: { id: string }; Body: unknown }>(
    "/api/miniapps/sessions/:id/state/private",
    { preHandler: requireUser },
    async (request) => {
      const current = caller(request);
      const body = blobBody.parse(request.body);
      return setPrivateState(
        app.db,
        app.hub,
        current.id,
        routeId(request.params.id),
        body.blob,
        { logger: app.log },
      );
    },
  );

  app.post<{ Params: { id: string }; Body: unknown }>(
    "/api/miniapps/sessions/:id/actions",
    { preHandler: requireUser },
    async (request, reply) => {
      const current = caller(request);
      const body = actionBody.parse(request.body);
      const result = appendAction(
        app.db,
        app.hub,
        current.id,
        routeId(request.params.id),
        body.type,
        body.payload,
        { logger: app.log },
      );
      return reply.code(201).send(result);
    },
  );

  app.post<{ Params: { id: string }; Body: unknown }>(
    "/api/miniapps/sessions/:id/settle",
    { preHandler: requireUser },
    async (request) => {
      const current = caller(request);
      const body = settleBody.parse(request.body);
      return {
        session: settle(
          app.db,
          app.hub,
          current.id,
          routeId(request.params.id),
          body.payouts,
          { logger: app.log },
        ),
      };
    },
  );

  app.post<{ Params: { id: string } }>(
    "/api/miniapps/sessions/:id/complete",
    { preHandler: requireUser },
    async (request) => {
      const current = caller(request);
      return {
        session: completeSession(app.db, app.hub, current.id, routeId(request.params.id), {
          logger: app.log,
        }),
      };
    },
  );

  app.post<{ Params: { id: string } }>(
    "/api/miniapps/sessions/:id/cancel",
    { preHandler: requireUser },
    async (request) => {
      const current = caller(request);
      return {
        session: cancel(app.db, app.hub, current.id, routeId(request.params.id), {
          isAdmin: current.isAdmin,
          audit: current.isAdmin,
          ip: clientIp(request),
          logger: app.log,
        }),
      };
    },
  );

  app.get<{ Params: { appId: string } }>(
    "/api/miniapps/:appId/storage",
    { preHandler: requireUser },
    async (request) => {
      const current = caller(request);
      const query = storageQuery.parse(request.query);
      return storageGet(
        app.db,
        current.id,
        request.params.appId,
        query.conversationId,
        query.key,
      );
    },
  );

  app.put<{ Params: { appId: string }; Body: unknown }>(
    "/api/miniapps/:appId/storage",
    { preHandler: requireUser },
    async (request) => {
      const current = caller(request);
      const body = storagePutBody.parse(request.body);
      return storageSet(
        app.db,
        current.id,
        request.params.appId,
        body.conversationId,
        body.key,
        body.value,
      );
    },
  );

  // --- admin --------------------------------------------------------------

  app.get("/api/admin/miniapps", { preHandler: requireAdmin }, async () => ({
    apps: listAdminApps(app.db),
  }));

  app.post("/api/admin/miniapps", { preHandler: requireAdmin }, async (request, reply) => {
    const current = caller(request);
    if (!request.isMultipart()) {
      throw new AppError(
        "unsupported_media_type",
        "Send multipart/form-data with a zip file in the `file` field",
        415,
      );
    }
    const file = await request.file({
      limits: { fileSize: MAX_MULTIPART_BYTES, files: 1 },
      throwFileSizeLimit: false,
    });
    if (file === undefined) throw new AppError("validation", "No file in the request.", 400);
    if (file.fieldname !== "file") {
      throw new AppError("validation", "The file field must be named `file`.", 400);
    }
    const buffer = await file.toBuffer();
    if (file.file.truncated) {
      throw new AppError("payload_too_large", "The bundle may be at most 2 MB uncompressed.", 413);
    }
    if (buffer.length === 0) throw new AppError("validation", "The file is empty.", 400);
    const installed = installUploaded(app.db, buffer, current.id, {
      uploadDir: resolveUploadDir(app.config.mediaDir),
      logger: app.log,
      ip: clientIp(request),
    });
    return reply.code(201).send({ app: installed });
  });

  app.get("/api/admin/miniapps/sessions", { preHandler: requireAdmin }, async (request) => {
    const query = adminSessionsQuery.parse(request.query);
    return { sessions: listAdminSessions(app.db, query.limit ?? 50) };
  });

  app.post<{ Params: { id: string } }>(
    "/api/admin/miniapps/sessions/:id/cancel",
    { preHandler: requireAdmin },
    async (request) => {
      const current = caller(request);
      return {
        session: cancel(app.db, app.hub, current.id, routeId(request.params.id), {
          isAdmin: true,
          audit: true,
          ip: clientIp(request),
          logger: app.log,
        }),
      };
    },
  );

  app.patch<{ Params: { id: string }; Body: unknown }>(
    "/api/admin/miniapps/:id",
    { preHandler: requireAdmin },
    async (request) => {
      const current = caller(request);
      const body = adminPatchBody.parse(request.body);
      return {
        app: updateApp(
          app.db,
          request.params.id,
          {
            ...(body.enabled === undefined ? {} : { enabled: body.enabled }),
            ...(body.channelIds === undefined ? {} : { channelIds: body.channelIds }),
          },
          current.id,
          { logger: app.log, ip: clientIp(request) },
        ),
      };
    },
  );

  app.delete<{ Params: { id: string } }>(
    "/api/admin/miniapps/:id",
    { preHandler: requireAdmin },
    async (request, reply) => {
      const current = caller(request);
      deleteApp(app.db, request.params.id, current.id, {
        uploadDir: resolveUploadDir(app.config.mediaDir),
        logger: app.log,
        ip: clientIp(request),
      });
      return reply.code(204).send();
    },
  );

  // --- lifecycle ----------------------------------------------------------

  let sweepTimer: NodeJS.Timeout | undefined;
  const runSweep = (): void => {
    try {
      sweepAbandoned(app.db, app.hub, Date.now(), app.log);
    } catch (error) {
      app.log.error({ err: error }, "miniapp abandon sweep failed");
    }
  };

  app.addHook("onReady", async () => {
    loadBuiltins(app.db, { logger: app.log });
    sweepTimer = setInterval(runSweep, SWEEP_INTERVAL_MS);
    sweepTimer.unref();
  });

  app.addHook("onClose", async () => {
    if (sweepTimer !== undefined) {
      clearInterval(sweepTimer);
      sweepTimer = undefined;
    }
  });
};

export default miniappsPlugin;
