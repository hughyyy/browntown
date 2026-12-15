/**
 * `POST /api/client-events` — the browser's allowlisted report channel.
 *
 * Klipy search and browser TTS run in the reader's browser (`D-27`, `D-40`), so
 * the server cannot see their failures. This route accepts exactly one of the
 * allowlisted event names plus an optional short detail, and writes it through
 * the app logger as `client.<event>`. There are no free-form fields: the body is
 * a strict object, and an unknown event name is a 400.
 *
 * 60 events per minute per user: a failure loop is diagnostic once, not every
 * retry.
 */
import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import { z } from "zod";
import { caller, originGuard, requireUser } from "../auth/guard.js";
import { AppError } from "../errors.js";
import { emitEvent, isClientEvent } from "../observability/events.js";

const bodySchema = z.strictObject({
  event: z.string().min(1).max(40),
  detail: z.string().max(200).optional(),
});

/** `60 / minute / user`; the key sees `request.user` thanks to the hook order. */
const CLIENT_EVENT_RATE_LIMIT = {
  max: 60,
  timeWindow: "1 minute",
  hook: "preHandler" as const,
  keyGenerator(request: FastifyRequest) {
    const user = request.user;
    return user === undefined ? `client-events:ip:${request.ip}` : `client-events:${user.id}`;
  },
  errorResponseBuilder() {
    return new AppError("rate_limited", "Too many client events; slow down.", 429);
  },
};

const clientEventsPlugin: FastifyPluginAsync = async (app) => {
  app.addHook("onRequest", originGuard);
  app.addHook("preHandler", requireUser);

  app.post(
    "/client-events",
    { config: { rateLimit: CLIENT_EVENT_RATE_LIMIT } },
    async (request, reply) => {
      const body = bodySchema.parse(request.body);
      if (!isClientEvent(body.event)) {
        throw new AppError("invalid_event", "Unknown client event.", 400);
      }
      emitEvent(app.log, `client.${body.event}`, {
        userId: caller(request).id,
        detail: body.detail ?? null,
      });
      return reply.code(204).send();
    },
  );
};

export default clientEventsPlugin;
