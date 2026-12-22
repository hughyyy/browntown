/**
 * Owner: MEDIA — `src/server/media/**` except `storage.ts` (a W0 contract).
 *
 * Implements: FR-17 (images), FR-18 (GIF mirror), FR-19 / FR-20 (voice notes),
 * FR-21 (queueing and retry), FR-24 (deleted-message media is unreachable),
 * FR-38, NFR-9.
 * Registered with prefix `/`; the routes live in the modules below:
 *   POST /api/uploads                                   media/uploads.ts
 *   POST /api/uploads/gif-url                           media/uploads.ts
 *   POST /api/attachments/:id/transcription/retry       media/transcriptions.ts
 *   GET  /api/uploads/:id/preview  (uploader's own unclaimed draft image, no-store)
 *   GET  /media/:id[?size=thumb]  (membership-checked, Range, private cache)
 *
 * Every route runs AUTH's `originGuard` + `requireUser`, exactly as the other
 * `/api` plugins do; handlers read `caller(request)`. Avatars are AUTH's
 * (`GET /api/users/:id/avatar`) — they belong to an account, not a message.
 *
 * One transcoder per process: its two-slot limiter is the process-wide cap on
 * ffmpeg/ffprobe runs, so it must not be constructed per request.
 */
import type { FastifyPluginAsync } from "fastify";
import { originGuard, requireUser } from "../auth/guard.js";
import { registerServeRoutes } from "../media/serve.js";
import { createTranscoder } from "../media/transcode.js";
import { registerTranscriptionRoutes } from "../media/transcriptions.js";
import { registerUploadRoutes } from "../media/uploads.js";

const mediaPlugin: FastifyPluginAsync = async (app) => {
  app.addHook("onRequest", originGuard);
  app.addHook("preHandler", requireUser);

  registerUploadRoutes(app, { transcoder: createTranscoder() });
  registerServeRoutes(app);
  registerTranscriptionRoutes(app);
};

export default mediaPlugin;
