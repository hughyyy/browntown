/**
 * The Fastify app factory. Every stream's plugin is registered here once, so no
 * downstream stream ever edits this file:
 *
 * | plugin                  | prefix |
 * |-------------------------|--------|
 * | plugins/auth.ts         | /api   |
 * | plugins/conversations.ts| /api   |
 * | plugins/gifs.ts         | /api   |
 * | plugins/media.ts        | /      |
 * | plugins/realtime.ts     | /      |
 * | plugins/tts.ts          | /api   |
 * | health/routes.ts        | /      |
 *
 * A plugin's own header lists the routes it will declare below its prefix.
 */
import cookie from "@fastify/cookie";
import helmet from "@fastify/helmet";
import multipart from "@fastify/multipart";
import rateLimit from "@fastify/rate-limit";
import fastifyStatic from "@fastify/static";
import websocket from "@fastify/websocket";
import Fastify, { type FastifyInstance } from "fastify";
import pino from "pino";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ZodError } from "zod";
import type { Access } from "./access.js";
import { logBufferStream } from "./admin/log-buffer.js";
import type { AppConfig } from "./config.js";
import type { Db } from "./db.js";
import { errorBody, toApiError } from "./errors.js";
import healthRoutes from "./health/routes.js";
import type { MediaStore } from "./media/storage.js";
import authPlugin from "./plugins/auth.js";
import conversationsPlugin from "./plugins/conversations.js";
import gifsPlugin from "./plugins/gifs.js";
import mediaPlugin from "./plugins/media.js";
import realtimePlugin from "./plugins/realtime.js";
import ttsPlugin from "./plugins/tts.js";
import observabilityPlugin from "./plugins/observability.js";
import clientEventsPlugin from "./plugins/client-events.js";
import tokensPlugin from "./plugins/tokens.js";
import pollsPlugin from "./plugins/polls.js";
import surfacesPlugin from "./plugins/surfaces.js";
import actionsPlugin from "./plugins/actions.js";
import miniappsPlugin from "./plugins/miniapps.js";
import type { Hub } from "./realtime/hub.js";

/** `dist/client`, resolved the same from `src/server` and `dist/server`. */
export const CLIENT_DIR = fileURLToPath(new URL("../../dist/client/", import.meta.url));

/** Largest single media upload (`D-04`, `D-27`; the edge caps at 25 MB too). */
export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

export interface AppDeps {
  db: Db;
  access: Access;
  media: MediaStore;
  hub: Hub;
}

export async function buildApp(config: AppConfig, deps: AppDeps): Promise<FastifyInstance> {
  // Every log line also lands in the admin console's in-memory tail, redacted
  // there before storage (`D-49`, `D-50`).
  const app = Fastify({
    logger: {
      level: config.logLevel,
      stream: pino.multistream([{ stream: process.stdout }, { stream: logBufferStream }]),
    },
    trustProxy: true,
  });

  app.decorate("config", config);
  app.decorate("db", deps.db);
  app.decorate("access", deps.access);
  app.decorate("media", deps.media);
  app.decorate("hub", deps.hub);

  await app.register(cookie, { secret: config.sessionSecret ?? undefined });
  await app.register(multipart, { limits: { fileSize: MAX_UPLOAD_BYTES } });
  // Client frames are tiny (typing / read / presence); 64 KiB is generous.
  await app.register(websocket, { options: { maxPayload: 64 * 1024 } });
  await app.register(helmet, {
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        "default-src": ["'self'"],
        "script-src": ["'self'"],
        // Vue's scoped styles and vuedemonde's accent overrides are inline.
        "style-src": ["'self'", "'unsafe-inline'"],
        // GIF search previews are hotlinked from Klipy's CDN (their terms forbid
        // proxying the media), so only the image hosts are opened up here.
        "img-src": [
          "'self'",
          "data:",
          "blob:",
          "https://static.klipy.com",
          "https://static1.klipy.com",
          "https://static2.klipy.com",
        ],
        "media-src": ["'self'", "blob:"],
        "connect-src": ["'self'", "ws:", "wss:", "https://api.klipy.com"],
        "font-src": ["'self'"],
        "object-src": ["'none'"],
        "base-uri": ["'self'"],
        "form-action": ["'self'"],
        "frame-ancestors": ["'none'"],
      },
    },
    crossOriginEmbedderPolicy: false,
  });
  await app.register(rateLimit, { global: false });

  // Production serves the built SPA; in dev, Vite does. Presence of the build
  // output is the signal, so `node dist/server/index.js` works without NODE_ENV.
  const serveClient = existsSync(join(CLIENT_DIR, "index.html"));
  if (serveClient) {
    await app.register(fastifyStatic, {
      root: CLIENT_DIR,
      prefix: "/",
      index: ["index.html"],
      cacheControl: false,
      setHeaders(response, path) {
        // Vite fingerprints everything under /assets; index.html must not cache.
        response.setHeader(
          "cache-control",
          path.includes("/assets/")
            ? "public, max-age=31536000, immutable"
            : "no-cache",
        );
      },
    });
  }

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof ZodError) {
      const detail = error.issues
        .map((issue) => `${issue.path.join(".") || "body"}: ${issue.message}`)
        .join("; ");
      reply.code(400).send(errorBody("validation", detail));
      return;
    }
    const { statusCode, body } = toApiError(error);
    if (statusCode >= 500) request.log.error({ err: error }, "request failed");
    reply.code(statusCode).send(body);
  });

  app.setNotFoundHandler((request, reply) => {
    const rawUrl = request.raw.url ?? request.url;
    const isApiPath =
      request.url.startsWith("/api") ||
      request.url.startsWith("/ws") ||
      request.url.startsWith("/media") ||
      request.url.startsWith("/healthz") ||
      request.url.startsWith("/miniapps") ||
      rawUrl.startsWith("/miniapps") ||
      rawUrl.includes("..") ||
      /%2e/i.test(rawUrl);
    // A path whose last segment has a dot is a missing file (after router
    // normalisation a traversal attempt can arrive as /package.json), never an
    // SPA route — answer 404 instead of index.html.
    const lastSegment = (request.url.split("?")[0] ?? "").split("/").pop() ?? "";
    const looksLikeFile = lastSegment.includes(".");
    if (serveClient && request.method === "GET" && !isApiPath && !looksLikeFile) {
      reply.type("text/html; charset=utf-8").sendFile("index.html");
      return;
    }
    reply.code(404).send(errorBody("not_found", "Not found"));
  });

  // Prefixes are fixed here; see the table in this file's header.
  await app.register(healthRoutes);
  await app.register(authPlugin, { prefix: "/api" });
  await app.register(conversationsPlugin, { prefix: "/api" });
  await app.register(gifsPlugin, { prefix: "/api" });
  await app.register(ttsPlugin, { prefix: "/api" });
  await app.register(observabilityPlugin);
  await app.register(clientEventsPlugin, { prefix: "/api" });
  await app.register(tokensPlugin, { prefix: "/api" });
  await app.register(pollsPlugin, { prefix: "/api" });
  await app.register(surfacesPlugin, { prefix: "/api" });
  await app.register(actionsPlugin, { prefix: "/api" });
  await app.register(miniappsPlugin);
  await app.register(mediaPlugin);
  await app.register(realtimePlugin);

  return app;
}
