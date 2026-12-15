/**
 * Owner: AUTH — `src/server/tts/**` (wave 5, `FR-46`, `FR-47`).
 *
 * Registered by `app.ts` with prefix `/api`. Routes:
 *
 *   GET  /tts/voices                 what this account may read aloud with (`FR-47`)
 *   POST /tts                        MP3 for one message; 30 per hour per user (`FR-46`)
 *   GET  /me/media-preferences       the account's voice and voice-note autoplay
 *   POST /me/media-preferences       saves either; `{user, mediaPreferences}`
 *   GET  /admin/users/:id/features   the `tts_xai` gate (`D-40`)
 *   PUT  /admin/users/:id/features   opens or closes it, with an audit row
 *
 * The gates — membership, the per-user entitlement and the text cap — live in
 * `tts/service.ts`; the provider call lives in `tts/provider.ts`. The route only
 * validates shapes and maps a refusal onto the status the client expects:
 *
 * | failure | status | code |
 * |---------|--------|------|
 * | gate closed | 403 | `tts_not_entitled` |
 * | no server voice / no token | 503 | `tts_unavailable` |
 * | message missing, deleted or not visible | 404 | `not_found` |
 * | over the character cap | 400 | `text_too_long` |
 * | no text to speak (attachment-only) | 400 | `no_text` |
 * | a voice id outside the catalog | 400 | `invalid_voice` |
 * | provider timeout, refusal or empty audio | 502 | `provider_failure` |
 *
 * `GET /me/media-preferences` is the read half of the write below: the profile
 * route in `plugins/auth.ts` predates the media preferences and is outside this
 * stream's write path, so the account's stored voice is read here instead.
 */
import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import { z } from "zod";
import { caller, originGuard, requireAdmin, requireUser } from "../auth/guard.js";
import { createConversationService } from "../conversations/service.js";
import { AppError } from "../errors.js";
import { createTtsProvider } from "../tts/provider.js";
import { createTtsService } from "../tts/service.js";
import { createUserService, presenceOf } from "../users/service.js";

const mediaPreferencesBody = z.strictObject({
  ttsVoice: z.string().min(1).max(64).nullable().optional(),
  autoplayVoice: z.boolean().optional(),
});

const synthBody = z.strictObject({
  messageId: z.number().int().positive(),
  voice: z.string().min(1).max(64).optional(),
});

const featureBody = z.strictObject({
  feature: z.string().min(1).max(64),
  enabled: z.boolean(),
});

const userIdParams = z.object({ id: z.coerce.number().int().positive() });

/** `D-40`: one xAI render per message listen is cheap; a loop is not. */
const synthRateLimit = {
  max: 30,
  timeWindow: "1 hour",
  hook: "preHandler" as const,
  keyGenerator(request: FastifyRequest) {
    const user = request.user;
    return user === undefined ? `tts:ip:${request.ip}` : `tts:user:${user.id}`;
  },
  // The plugin throws the builder's return value; it must be an `AppError` for
  // the app's error handler to answer 429 in the usual body shape.
  errorResponseBuilder() {
    return new AppError(
      "rate_limited",
      "Too many read-aloud requests. Try again in an hour.",
      429,
    );
  },
};

const ttsPlugin: FastifyPluginAsync = async (app) => {
  // AUTH's guards, applied to the whole plugin: the Origin check first, then the
  // session check, so the rate limiter's key has `request.user`.
  app.addHook("onRequest", originGuard);
  app.addHook("preHandler", requireUser);

  const users = createUserService(app.db);
  const conversations = createConversationService({
    db: app.db,
    hub: app.hub,
    presenceOf: (userId) => presenceOf(app, userId),
  });
  const provider = createTtsProvider({
    db: app.db,
    tokenKey: app.config.tokenEncKey,
  });
  const tts = createTtsService({ db: app.db, conversations, provider, logger: app.log });

  /** The `{user, mediaPreferences}` answer both preference routes send. */
  function preferencesView(userId: number) {
    const account = users.getAccount(userId);
    if (account === undefined) throw new AppError("not_found", "No such user.", 404);
    return {
      user: users.toProfile(account, presenceOf(app, userId)),
      mediaPreferences: tts.readMediaPreferences(userId),
    };
  }

  app.get("/tts/voices", async (request) => tts.voices(caller(request)));

  app.post<{ Body: unknown }>(
    "/tts",
    { config: { rateLimit: synthRateLimit } },
    async (request, reply) => {
      const body = synthBody.parse(request.body);
      const { audio } = await tts.synthesize(caller(request), {
        messageId: body.messageId,
        voice: body.voice ?? null,
      });
      return reply
        .header("content-type", "audio/mpeg")
        .header("cache-control", "private, no-store")
        .send(audio);
    },
  );

  app.get("/me/media-preferences", async (request) => preferencesView(caller(request).id));

  app.post<{ Body: unknown }>("/me/media-preferences", async (request) => {
    const patch = mediaPreferencesBody.parse(request.body);
    const { id: userId } = caller(request);
    tts.writeMediaPreferences(userId, patch);
    return preferencesView(userId);
  });

  app.get("/admin/users/:id/features", { preHandler: requireAdmin }, async (request) => {
    const { id } = userIdParams.parse(request.params);
    return { features: tts.listFeatures(id) };
  });

  app.put<{ Body: unknown }>(
    "/admin/users/:id/features",
    { preHandler: requireAdmin },
    async (request) => {
      const { id } = userIdParams.parse(request.params);
      const body = featureBody.parse(request.body);
      const features = tts.setFeature({
        actorId: caller(request).id,
        actorIp: request.ip === "" ? null : request.ip,
        userId: id,
        feature: body.feature,
        enabled: body.enabled,
      });
      return { features };
    },
  );
};

export default ttsPlugin;
