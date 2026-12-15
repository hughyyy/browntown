/**
 * Owner: CHAT-SERVER — `src/server/conversations/**`, `src/server/messages/**`,
 * `src/server/search/**`.
 *
 * Implements: FR-10 … FR-16, FR-23 … FR-25, FR-27 … FR-31, FR-40, NFR-3.
 * Registered with prefix `/api`; routes:
 *   GET    /conversations                  GET  /conversations/self
 *   POST   /conversations
 *   PATCH  /conversations/:id              POST /conversations/:id/leave
 *   POST   /conversations/:id/avatar        GET  /conversations/:id/avatar
 *   GET    /conversations/:id/messages
 *   POST   /conversations/:id/messages
 *   PATCH  /messages/:id                   DELETE /messages/:id
 *   POST   /messages/:id/reactions
 *   GET    /channels
 *   GET    /search?q=
 *   GET    /admin/conversations            PATCH /admin/conversations/:id/owner
 *   GET, POST /admin/agents                PATCH/DELETE /admin/agents/:id
 *   GET    /admin/agent-runs
 *
 * Every route is authenticated by the `bt_session` cookie before the handler
 * runs, and every handler passes the caller's id into a service that re-checks
 * conversation membership. Bodies and query strings are validated with zod;
 * failures keep W0's `{error:{code,message}}` shape through the app handler.
 */
import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import { z } from "zod";
import type { ProviderName } from "../../shared/types.js";
import { createOpenAiProvider } from "../agents/provider.js";
import { listAgentRuns } from "../agents/queue.js";
import { createAgentRunner } from "../agents/runner.js";
import { createAgentService } from "../agents/service.js";
import { caller, originGuard, requireAdmin, requireUser } from "../auth/guard.js";
import {
  createConversationService,
  type ConversationSummaryView,
} from "../conversations/service.js";
import { AppError } from "../errors.js";
import { ImageRejectedError } from "../media/storage.js";
import {
  MAX_ATTACHMENTS,
  MAX_BODY_LENGTH,
  createMessageService,
} from "../messages/service.js";
import { deleteAvatarFiles } from "../users/avatar.js";
import { presenceOf } from "../users/service.js";
import { createProviderService } from "../providers/service.js";
import { createSearchService } from "../search/service.js";

/** Route params are ids; anything else is indistinguishable from absent. */
function routeId(value: string): number {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) {
    throw new AppError("not_found", "Not found", 404);
  }
  return id;
}

/** Largest conversation avatar (`FR-5` applies the same 5 MB account cap). */
const MAX_AVATAR_BYTES = 5 * 1024 * 1024;

/** Per-user limits from `docs/02-architecture.md` §8, keyed after auth runs. */
function rateLimit(max: number, timeWindow = 60_000) {
  return {
    rateLimit: {
      max,
      timeWindow,
      hook: "preHandler" as const,
      keyGenerator: (request: FastifyRequest) => String(request.user?.id ?? request.ip),
      // The plugin throws whatever this returns; an AppError keeps W0's body shape.
      errorResponseBuilder: () => new AppError("rate_limited", "Too many requests; slow down.", 429),
    },
  };
}

const createConversationSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("group"),
    name: z.string().trim().min(1).max(64),
    memberIds: z.array(z.number().int().positive()).max(200).default([]),
    avatarKey: z.string().min(1).max(200).nullable().optional(),
  }),
  z.strictObject({
    kind: z.literal("channel"),
    name: z.string().trim().min(1).max(64),
    postPolicy: z.enum(["everyone", "admins"]).default("admins"),
  }),
  z.strictObject({
    kind: z.literal("dm"),
    userId: z.number().int().positive(),
  }),
]);

const updateConversationSchema = z
  .strictObject({
    name: z.string().trim().min(1).max(64).optional(),
    avatarKey: z.string().min(1).max(200).nullable().optional(),
    postPolicy: z.enum(["everyone", "admins"]).optional(),
    isArchived: z.boolean().optional(),
    add: z.array(z.number().int().positive()).max(200).optional(),
    remove: z.array(z.number().int().positive()).max(200).optional(),
  })
  .refine((value) => Object.keys(value).length > 0, { message: "No change requested" });

const pageQuerySchema = z
  .strictObject({
    before: z.coerce.number().int().positive().optional(),
    after: z.coerce.number().int().positive().optional(),
    limit: z.coerce.number().int().min(1).max(50).optional(),
  });

const sendMessageSchema = z.strictObject({
  body: z.string().max(MAX_BODY_LENGTH).optional(),
  attachmentIds: z.array(z.number().int().positive()).max(MAX_ATTACHMENTS).optional(),
  clientNonce: z.string().min(1).max(64).optional(),
});

const editMessageSchema = z.strictObject({
  body: z.string().min(1).max(MAX_BODY_LENGTH),
});

const reactionSchema = z.strictObject({
  emoji: z.string().min(1).max(64),
});

const adminOwnerSchema = z.strictObject({
  userId: z.number().int().positive(),
});

/** Mirrors `ProviderName`; agents can be pointed at any configured provider. */
const AGENT_PROVIDERS = [
  "klipy",
  "xai",
  "openrouter",
  "huggingface",
  "scrappey",
] as const satisfies readonly ProviderName[];

const AGENT_TOOLS = ["read_conversation", "search_conversation", "web_search"] as const;

const createAgentBody = z.strictObject({
  handle: z.string().min(1).max(64),
  displayName: z.string().min(1).max(32).optional(),
  avatarKey: z.string().min(1).max(200).nullable().optional(),
  provider: z.enum(AGENT_PROVIDERS),
  model: z.string().trim().min(1).max(200),
  systemPrompt: z.string().min(1).max(20_000),
  contextLimit: z.number().int().min(1).max(200).optional(),
  tools: z.array(z.enum(AGENT_TOOLS)).max(10).optional(),
  maxToolCalls: z.number().int().min(0).max(10).optional(),
  timeoutMs: z.number().int().min(1000).max(300_000).optional(),
  maxOutputTokens: z.number().int().min(16).max(8192).optional(),
  isPublic: z.boolean().optional(),
});

const agentRunsQuery = z.strictObject({
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

const updateAgentBody = z
  .strictObject({
    displayName: z.string().min(1).max(32).optional(),
    avatarKey: z.string().min(1).max(200).nullable().optional(),
    provider: z.enum(AGENT_PROVIDERS).optional(),
    model: z.string().trim().min(1).max(200).optional(),
    systemPrompt: z.string().min(1).max(20_000).optional(),
    contextLimit: z.number().int().min(1).max(200).optional(),
    tools: z.array(z.enum(AGENT_TOOLS)).max(10).optional(),
    maxToolCalls: z.number().int().min(0).max(10).optional(),
    timeoutMs: z.number().int().min(1000).max(300_000).optional(),
    maxOutputTokens: z.number().int().min(16).max(8192).optional(),
    isPublic: z.boolean().optional(),
    enabled: z.boolean().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, { message: "No change requested" });

const channelQuerySchema = z.strictObject({
  includeArchived: z.enum(["true", "false"]).optional(),
});

const searchQuerySchema = z.strictObject({
  q: z.string().trim().min(1).max(200),
  conversationId: z.coerce.number().int().positive().optional(),
  authorId: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).optional(),
});

const conversationsPlugin: FastifyPluginAsync = async (app) => {
  // AUTH's guards, applied to the whole plugin: the Origin check first, then
  // the session check on every route. The rate-limit hook (added when each
  // route is declared) therefore sees `request.user`.
  app.addHook("onRequest", originGuard);
  app.addHook("preHandler", requireUser);

  const agents = createAgentService({ db: app.db, hub: app.hub });
  const conversations = createConversationService({
    db: app.db,
    hub: app.hub,
    presenceOf: (userId) => presenceOf(app, userId),
    logger: app.log,
  });
  const messages = createMessageService({
    db: app.db,
    hub: app.hub,
    conversations,
    logger: app.log,
  });
  const search = createSearchService({ db: app.db, conversations });

  // The runtime: one in-process loop, one run at a time (`FR-50`). Tests build
  // the app with NODE_ENV=test and drive a runner with a fake provider instead.
  const providers = createProviderService(app.db, { tokenKey: app.config.tokenEncKey });
  const readToken = (provider: ProviderName): string | null => providers.readToken(provider);
  const agentRunner = createAgentRunner({
    db: app.db,
    messages,
    search,
    provider: createOpenAiProvider({ readToken, fetch: globalThis.fetch }),
    readToken,
    fetch: globalThis.fetch,
    budgetMicros: app.config.agentDailyBudgetMicros,
    logger: app.log,
  });
  if (app.config.nodeEnv !== "test") {
    app.addHook("onReady", async () => {
      agentRunner.start();
    });
  }
  app.addHook("onClose", async () => {
    agentRunner.stop();
  });

  app.get("/conversations", async (request) => {
    const { id: userId } = caller(request);
    return { conversations: conversations.listForUser(userId) };
  });

  app.post<{ Body: unknown }>("/conversations", async (request, reply) => {
    const { id: userId } = caller(request);
    const body = createConversationSchema.parse(request.body);
    const conversation =
      body.kind === "group"
        ? conversations.createGroup(userId, {
            name: body.name,
            memberIds: body.memberIds,
            avatarKey: body.avatarKey,
          })
        : body.kind === "channel"
          ? conversations.createChannel(userId, {
              name: body.name,
              postPolicy: body.postPolicy,
            })
          : conversations.getOrCreateDm(userId, body.userId);
    return reply.code(201).send({ conversation });
  });

  app.get("/conversations/self", async (request) => {
    const { id: userId } = caller(request);
    return { conversation: conversations.ensureSelfConversation(userId) };
  });

  app.patch<{ Params: { id: string }; Body: unknown }>(
    "/conversations/:id",
    async (request) => {
      const { id: userId } = caller(request);
      const conversationId = routeId(request.params.id);
      const body = updateConversationSchema.parse(request.body);

      let conversation: ConversationSummaryView | null = null;
      if (body.name !== undefined || body.avatarKey !== undefined) {
        conversation = conversations.update(userId, conversationId, {
          ...(body.name === undefined ? {} : { name: body.name }),
          ...(body.avatarKey === undefined ? {} : { avatarKey: body.avatarKey }),
        });
      }
      if (body.add !== undefined || body.remove !== undefined) {
        conversation = conversations.setMembers(userId, conversationId, {
          ...(body.add === undefined ? {} : { add: body.add }),
          ...(body.remove === undefined ? {} : { remove: body.remove }),
        });
      }
      if (body.postPolicy !== undefined) {
        conversation = conversations.setPostPolicy(userId, conversationId, body.postPolicy);
      }
      if (body.isArchived !== undefined) {
        conversation = conversations.setArchived(userId, conversationId, body.isArchived);
      }
      if (conversation === null) {
        throw new AppError("validation", "No change requested", 400);
      }
      return { conversation };
    },
  );

  app.get<{ Params: { id: string } }>(
    "/conversations/:id/avatar",
    async (request, reply) => {
      const { id: userId } = caller(request);
      const conversationId = routeId(request.params.id);
      const key = conversations.conversationAvatarKey(conversationId, userId);
      if (key === null) throw new AppError("not_found", "Not found", 404);
      const media = await app.media.openMedia(key);
      if (media === null) throw new AppError("not_found", "Not found", 404);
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
    "/conversations/:id/avatar",
    { config: rateLimit(20, 60 * 60_000) },
    async (request) => {
      const { id: userId } = caller(request);
      const conversationId = routeId(request.params.id);
      // Authorize before reading bytes: an unauthorized upload stores nothing.
      conversations.assertAvatarWriter(userId, conversationId);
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

      let storedKey: string;
      try {
        storedKey = (await app.media.putImage(buffer, "avatar")).key;
      } catch (error) {
        if (error instanceof ImageRejectedError) {
          throw new AppError("unsupported_image", "That file is not an image.", 415);
        }
        throw error;
      }

      // Bytes first, row second; if the row write loses a race, the new file goes.
      try {
        const result = conversations.setAvatar(userId, conversationId, storedKey);
        if (result.previousKey !== null) {
          await deleteAvatarFiles(app.config.mediaDir, result.previousKey);
        }
        return { conversation: result.conversation };
      } catch (error) {
        await deleteAvatarFiles(app.config.mediaDir, storedKey);
        throw error;
      }
    },
  );

  app.post<{ Params: { id: string } }>(
    "/conversations/:id/leave",
    async (request) => {
      const { id: userId } = caller(request);
      return conversations.leave(userId, routeId(request.params.id), {
        // Best-effort unlink after the row is gone; the store has no delete by
        // design, so this reuses AUTH's path-guarded key+thumb removal.
        async onConversationDeleted(storageKeys) {
          const results = await Promise.allSettled(
            storageKeys.map((key) => deleteAvatarFiles(app.config.mediaDir, key)),
          );
          for (const result of results) {
            if (result.status === "rejected") {
              app.log.warn({ err: result.reason }, "conversation file cleanup failed");
            }
          }
        },
      });
    },
  );

  app.get<{ Params: { id: string } }>(
    "/conversations/:id/messages",
    async (request) => {
      const { id: userId } = caller(request);
      const conversationId = routeId(request.params.id);
      const query = pageQuerySchema.parse(request.query);
      return messages.page(userId, conversationId, query);
    },
  );

  app.post<{ Params: { id: string }; Body: unknown }>(
    "/conversations/:id/messages",
    { config: rateLimit(30) },
    async (request, reply) => {
      const { id: userId } = caller(request);
      const conversationId = routeId(request.params.id);
      const body = sendMessageSchema.parse(request.body);
      const message = messages.send(userId, conversationId, {
        ...(body.body === undefined ? {} : { body: body.body }),
        ...(body.attachmentIds === undefined ? {} : { attachmentIds: body.attachmentIds }),
      });
      return reply.code(201).send({ message, clientNonce: body.clientNonce ?? null });
    },
  );

  app.patch<{ Params: { id: string }; Body: unknown }>(
    "/messages/:id",
    async (request) => {
      const { id: userId } = caller(request);
      const messageId = routeId(request.params.id);
      const body = editMessageSchema.parse(request.body);
      return { message: messages.edit(userId, messageId, body.body) };
    },
  );

  app.delete<{ Params: { id: string } }>("/messages/:id", async (request) => {
    const { id: userId } = caller(request);
    messages.softDelete(userId, routeId(request.params.id));
    return { ok: true };
  });

  app.post<{ Params: { id: string }; Body: unknown }>(
    "/messages/:id/reactions",
    async (request) => {
      const { id: userId } = caller(request);
      const messageId = routeId(request.params.id);
      const body = reactionSchema.parse(request.body);
      return { message: messages.toggleReaction(userId, messageId, body.emoji) };
    },
  );

  app.get("/channels", async (request) => {
    const { id: userId } = caller(request);
    const query = channelQuerySchema.parse(request.query);
    return {
      channels: conversations.listChannels(userId, {
        includeArchived: query.includeArchived === "true",
      }),
    };
  });

  app.get("/search", { config: rateLimit(30) }, async (request) => {
    const { id: userId } = caller(request);
    const query = searchQuerySchema.parse(request.query);
    return { results: search.search(userId, query) };
  });

  // Admin metadata (`D-54`): structure only, never message text.
  app.post("/admin/agents", { preHandler: requireAdmin }, async (request, reply) => {
    const body = createAgentBody.parse(request.body);
    const agent = await agents.create(body);
    return reply.code(201).send({ agent });
  });

  app.get("/admin/agents", { preHandler: requireAdmin }, async () => ({
    agents: agents.list(),
  }));

  app.patch<{ Params: { id: string }; Body: unknown }>(
    "/admin/agents/:id",
    { preHandler: requireAdmin },
    async (request) => {
      const body = updateAgentBody.parse(request.body);
      return { agent: agents.update(routeId(request.params.id), body) };
    },
  );

  app.delete<{ Params: { id: string } }>(
    "/admin/agents/:id",
    { preHandler: requireAdmin },
    async (request, reply) => {
      agents.deactivate(routeId(request.params.id));
      return reply.code(204).send();
    },
  );

  app.get("/admin/agent-runs", { preHandler: requireAdmin }, async (request) => {
    const query = agentRunsQuery.parse(request.query);
    return { runs: listAgentRuns(app.db, query.limit ?? 50) };
  });

  app.get("/admin/conversations", { preHandler: requireAdmin }, async (request) => {
    const { id: adminId } = caller(request);
    return { conversations: conversations.listAdminConversations(adminId) };
  });

  app.patch<{ Params: { id: string }; Body: unknown }>(
    "/admin/conversations/:id/owner",
    { preHandler: requireAdmin },
    async (request) => {
      const { id: adminId } = caller(request);
      const conversationId = routeId(request.params.id);
      const body = adminOwnerSchema.parse(request.body);
      return {
        conversation: conversations.transferOwner(adminId, conversationId, body.userId),
      };
    },
  );
};

export default conversationsPlugin;
