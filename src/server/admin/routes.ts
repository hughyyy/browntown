/**
 * The admin console's own routes (`FR-52`), registered inside the `/api` plugin
 * so they inherit the prefix and the Origin guard.
 *
 * Everything here is admin-only (`requireAdmin`); every mutation goes through
 * `admin/service.ts`, which writes the audit row in the same transaction.
 */
import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import { z } from "zod";
import { caller, requireAdmin } from "../auth/guard.js";
import { AppError } from "../errors.js";
import { createProviderService } from "../providers/service.js";
import { listAudit } from "./audit.js";
import { LOG_BUFFER_LIMIT, logBuffer } from "./log-buffer.js";
import { createAdminService } from "./service.js";

const userIdParams = z.object({ id: z.coerce.number().int().positive() });
const userPatchBody = z.strictObject({
  isAdmin: z.boolean().optional(),
  isActive: z.boolean().optional(),
  handle: z.string().min(1).max(64).optional(),
});
const usersQuery = z.object({
  q: z.string().max(64).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});
const inviteIdParams = z.object({ id: z.string().min(6).max(64) });
/** The list hands out 12 hex characters; longer ids (a full hash) also work. */
const INVITE_ID_PATTERN = /^[0-9a-f]{6,64}$/;
const auditQuery = z.object({
  limit: z.coerce.number().int().min(1).max(200).optional(),
  before: z.coerce.number().int().min(0).optional(),
});
const logsQuery = z.object({
  limit: z.coerce.number().int().min(1).max(LOG_BUFFER_LIMIT).optional(),
});

function clientIp(request: FastifyRequest): string | null {
  return request.ip === "" ? null : request.ip;
}

const adminRoutes: FastifyPluginAsync = async (app) => {
  const admin = createAdminService(app.db, {
    publicOrigin: app.config.publicOrigin,
    logger: app.log,
  });
  const providers = createProviderService(app.db, { tokenKey: app.config.tokenEncKey });

  app.get("/admin/users", { preHandler: requireAdmin }, async (request) => {
    const query = usersQuery.parse(request.query);
    return admin.listUsers({ q: query.q, limit: query.limit });
  });

  app.patch("/admin/users/:id", { preHandler: requireAdmin }, async (request) => {
    const { id } = userIdParams.parse(request.params);
    const patch = userPatchBody.parse(request.body);
    return admin.updateUser({
      actorId: caller(request).id,
      userId: id,
      patch,
      ip: clientIp(request),
    });
  });

  app.post("/admin/users/:id/reset-link", { preHandler: requireAdmin }, async (request) => {
    const { id } = userIdParams.parse(request.params);
    return admin.mintResetLink({ actorId: caller(request).id, userId: id, ip: clientIp(request) });
  });

  app.get("/admin/invites", { preHandler: requireAdmin }, async () => admin.listInvites());

  app.delete("/admin/invites/:id", { preHandler: requireAdmin }, async (request, reply) => {
    const { id } = inviteIdParams.parse(request.params);
    if (!INVITE_ID_PATTERN.test(id)) throw new AppError("not_found", "No such invite.", 404);
    admin.revokeInvite({ actorId: caller(request).id, idPrefix: id, ip: clientIp(request) });
    return reply.code(204).send();
  });

  app.get("/admin/audit", { preHandler: requireAdmin }, async (request) => {
    const query = auditQuery.parse(request.query);
    return listAudit(app.db, { limit: query.limit ?? 50, before: query.before });
  });

  app.get("/admin/export", { preHandler: requireAdmin }, async () =>
    admin.buildExport({
      providers: providers.listProviders(),
      functions: providers.listFunctions(),
    }),
  );

  app.get("/admin/logs", { preHandler: requireAdmin }, async (request) => {
    const query = logsQuery.parse(request.query);
    return logBuffer.recent(query.limit ?? 200);
  });
};

export default adminRoutes;
