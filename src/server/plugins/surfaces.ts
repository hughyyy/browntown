/**
 * Owner: SURFACES — channel surfaces, pins and flair (`FR-55`…`FR-58`,
 * `D-59`…`D-62`).
 *
 * Registered with prefix `/api`. Routes:
 *   GET    /conversations/:id/surface
 *   PATCH  /conversations/:id/topic
 *   POST   /conversations/:id/background
 *   DELETE /conversations/:id/background
 *   GET    /conversations/:id/background
 *   GET    /conversations/:id/pins
 *   POST   /messages/:id/pin
 *   DELETE /messages/:id/pin
 *   PATCH  /me/flair
 *   GET    /users/:id/flair
 *
 * Every route is session-required through AUTH's guards. Authorization and
 * token charging live in `surfaces/service.ts`; this module only validates
 * shapes, reads multipart bytes and maps images onto the media store.
 */
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { caller, originGuard, requireUser } from "../auth/guard.js";
import { AppError } from "../errors.js";
import { ImageRejectedError } from "../media/storage.js";
import { deleteAvatarFiles } from "../users/avatar.js";
import { createUserService } from "../users/service.js";
import { sweepExpiredFlairOverrides } from "../surfaces/effects.js";
import {
  assertSurfaceWriter,
  clearBackground,
  ensurePinDeleteTrigger,
  getBackgroundKey,
  getSurface,
  getUserFlair,
  listPins,
  pinMessage,
  setBackground,
  setOwnFlair,
  setTopic,
  unpinMessage,
} from "../surfaces/service.js";

/** `FR-55` image upload cap, identical to avatars (`FR-5`). */
const MAX_BACKGROUND_BYTES = 5 * 1024 * 1024;

function routeId(value: string): number {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) throw new AppError("not_found", "Not found", 404);
  return id;
}

const topicBody = z.strictObject({ topic: z.string().nullable() });
const pinBody = z.strictObject({
  replaceMessageId: z.number().int().positive().optional(),
});
const flairBody = z.strictObject({ flair: z.string().nullable() });

const surfacesPlugin: FastifyPluginAsync = async (app) => {
  app.addHook("onRequest", originGuard);
  app.addHook("preHandler", requireUser);

  const users = createUserService(app.db);
  ensurePinDeleteTrigger(app.db);

  // `FR-58`/`D-62`: expired overrides return the user's own flair.
  const sweepTimer = setInterval(() => {
    try {
      sweepExpiredFlairOverrides(app.db, app.hub, Date.now(), app.log);
    } catch (error) {
      app.log.warn({ err: error }, "flair override sweep failed");
    }
  }, 30_000);
  sweepTimer.unref();
  app.addHook("onClose", async () => {
    clearInterval(sweepTimer);
  });

  app.get<{ Params: { id: string } }>("/conversations/:id/surface", async (request) => {
    const { id: userId } = caller(request);
    return getSurface(app.db, userId, routeId(request.params.id));
  });

  app.patch<{ Params: { id: string }; Body: unknown }>(
    "/conversations/:id/topic",
    async (request) => {
      const { id: actorId } = caller(request);
      const conversationId = routeId(request.params.id);
      const body = topicBody.parse(request.body);
      return setTopic(app.db, actorId, conversationId, body.topic, app.log);
    },
  );

  app.get<{ Params: { id: string } }>(
    "/conversations/:id/background",
    async (request, reply) => {
      const { id: viewerId } = caller(request);
      const conversationId = routeId(request.params.id);
      const key = getBackgroundKey(app.db, viewerId, conversationId);
      if (key === null) throw new AppError("not_found", "No background set", 404);
      const media = await app.media.openMedia(key);
      if (media === null) throw new AppError("not_found", "No background set", 404);
      return reply
        .header("content-type", media.mime)
        .header("content-length", media.size)
        .header("x-content-type-options", "nosniff")
        .header("cache-control", "private, max-age=31536000, immutable")
        .header("content-disposition", "inline")
        .send(media.stream);
    },
  );

  app.post<{ Params: { id: string } }>(
    "/conversations/:id/background",
    async (request) => {
      const { id: actorId } = caller(request);
      const conversationId = routeId(request.params.id);
      // Authorize before reading bytes: an unauthorized upload stores nothing.
      assertSurfaceWriter(app.db, actorId, conversationId);
      if (!request.isMultipart()) {
        throw new AppError(
          "unsupported_media_type",
          "Send multipart/form-data with an image file.",
          415,
        );
      }
      const file = await request.file({
        limits: { fileSize: MAX_BACKGROUND_BYTES, files: 1 },
        throwFileSizeLimit: false,
      });
      if (file === undefined) throw new AppError("validation", "No file in the request.", 400);
      const buffer = await file.toBuffer();
      if (file.file.truncated) {
        throw new AppError("payload_too_large", "Backgrounds must be 5 MB or smaller.", 413);
      }
      if (buffer.length === 0) throw new AppError("validation", "The file is empty.", 400);

      let storedKey: string;
      try {
        storedKey = (await app.media.putImage(buffer, "photo")).key;
      } catch (error) {
        if (error instanceof ImageRejectedError) {
          throw new AppError("unsupported_image", "That file is not an image.", 415);
        }
        throw error;
      }

      try {
        const result = setBackground(app.db, actorId, conversationId, storedKey, app.log);
        if (result.previousKey !== null) {
          await deleteAvatarFiles(app.config.mediaDir, result.previousKey);
        }
        return result.surface;
      } catch (error) {
        await deleteAvatarFiles(app.config.mediaDir, storedKey);
        throw error;
      }
    },
  );

  app.delete<{ Params: { id: string } }>(
    "/conversations/:id/background",
    async (request) => {
      const { id: actorId } = caller(request);
      const conversationId = routeId(request.params.id);
      const result = clearBackground(app.db, actorId, conversationId, app.log);
      if (result.previousKey !== null) {
        await deleteAvatarFiles(app.config.mediaDir, result.previousKey);
      }
      return result.surface;
    },
  );

  app.get<{ Params: { id: string } }>("/conversations/:id/pins", async (request) => {
    const { id: viewerId } = caller(request);
    return { pins: listPins(app.db, viewerId, routeId(request.params.id)) };
  });

  app.post<{ Params: { id: string }; Body: unknown }>(
    "/messages/:id/pin",
    async (request) => {
      const { id: actorId } = caller(request);
      const messageId = routeId(request.params.id);
      const rawBody: unknown = request.body ?? {};
      const body = pinBody.parse(rawBody);
      const pins = pinMessage(app.db, actorId, messageId, Date.now(), {
        ...(body.replaceMessageId === undefined
          ? {}
          : { replaceMessageId: body.replaceMessageId }),
        logger: app.log,
      });
      return { pins };
    },
  );

  app.delete<{ Params: { id: string } }>("/messages/:id/pin", async (request) => {
    const { id: actorId } = caller(request);
    unpinMessage(app.db, actorId, routeId(request.params.id), Date.now(), app.log);
    return { ok: true };
  });

  app.patch<{ Body: unknown }>("/me/flair", async (request) => {
    const { id: userId } = caller(request);
    const body = flairBody.parse(request.body);
    return { flair: setOwnFlair(app.db, userId, body.flair, Date.now(), app.log) };
  });

  app.get<{ Params: { id: string } }>("/users/:id/flair", async (request) => {
    const { id: viewerId } = caller(request);
    const targetId = routeId(request.params.id);
    const account = users.getAccount(targetId);
    if (
      account === undefined ||
      !account.isActive ||
      !users.visibleTo(viewerId, account)
    ) {
      throw new AppError("not_found", "No such user.", 404);
    }
    return getUserFlair(app.db, targetId, Date.now());
  });
};

export default surfacesPlugin;
