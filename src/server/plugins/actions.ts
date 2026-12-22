/**
 * Owner: ACTIONS — governance action catalogue and proposals (`FR-59`,
 * `FR-60`, `D-58`, `D-60`, `D-64`). Registered with prefix `/api`; routes:
 *
 *   GET   /admin/actions               catalogue (admin)
 *   PATCH /admin/actions/:id           edit label/description/cost/enabled (admin)
 *   GET   /actions                     enabled catalogue for signed-in users
 *   POST  /conversations/:id/actions   {kind, params, durationHours?} → 201 {proposal, poll}
 *   GET   /conversations/:id/proposals {proposals}
 *   GET   /proposals/:id               {proposal, poll}
 *
 * Every route requires the session cookie. Group membership and plan rules
 * live in the service. A 30-second sweep resolves open proposals whose poll is
 * closed; it is unref'd and cleared on app close.
 */
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { caller, originGuard, requireAdmin, requireUser } from "../auth/guard.js";
import { AppError } from "../errors.js";
import {
  getProposal,
  listActions,
  listEnabledActions,
  listProposals,
  proposeAction,
  sweepProposals,
  updateAction,
  type UpdateActionPatch,
} from "../actions/service.js";

const SWEEP_INTERVAL_MS = 30_000;

function routeId(value: string): number {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) {
    throw new AppError("not_found", "Not found", 404);
  }
  return id;
}

const updateActionBody = z.strictObject({
  label: z.string().optional(),
  description: z.string().nullable().optional(),
  defaultCost: z.number().optional(),
  enabled: z.boolean().optional(),
});

const proposeActionBody = z.strictObject({
  kind: z.string(),
  params: z.unknown().optional(),
  durationHours: z.number().optional(),
});

const actionsPlugin: FastifyPluginAsync = async (app) => {
  app.addHook("onRequest", originGuard);

  app.get("/admin/actions", { preHandler: requireAdmin }, async () => ({
    actions: listActions(app.db),
  }));

  app.patch<{ Params: { id: string }; Body: unknown }>(
    "/admin/actions/:id",
    { preHandler: requireAdmin },
    async (request) => {
      const { id: adminId } = caller(request);
      const body = updateActionBody.parse(request.body);
      const patch: UpdateActionPatch = {};
      if (body.label !== undefined) patch.label = body.label;
      if (body.description !== undefined) patch.description = body.description;
      if (body.defaultCost !== undefined) patch.defaultCost = body.defaultCost;
      if (body.enabled !== undefined) patch.enabled = body.enabled;
      const action = updateAction(
        app.db,
        adminId,
        routeId(request.params.id),
        patch,
        {
          ip: request.ip === "" ? null : request.ip,
          logger: app.log,
        },
      );
      return { action };
    },
  );

  app.get("/actions", { preHandler: requireUser }, async () => ({
    actions: listEnabledActions(app.db),
  }));

  app.post<{ Params: { id: string }; Body: unknown }>(
    "/conversations/:id/actions",
    { preHandler: requireUser },
    async (request, reply) => {
      const { id: userId } = caller(request);
      const conversationId = routeId(request.params.id);
      const body = proposeActionBody.parse(request.body);
      const result = proposeAction(
        app.db,
        app.hub,
        {
          conversationId,
          proposedBy: userId,
          kind: body.kind,
          params: body.params ?? {},
          ...(body.durationHours === undefined ? {} : { durationHours: body.durationHours }),
        },
        app.log,
      );
      return reply.code(201).send(result);
    },
  );

  app.get<{ Params: { id: string } }>(
    "/conversations/:id/proposals",
    { preHandler: requireUser },
    async (request) => {
      const { id: userId } = caller(request);
      const conversationId = routeId(request.params.id);
      return { proposals: listProposals(app.db, userId, conversationId) };
    },
  );

  app.get<{ Params: { id: string } }>(
    "/proposals/:id",
    { preHandler: requireUser },
    async (request) => {
      const { id: userId } = caller(request);
      return getProposal(app.db, userId, routeId(request.params.id));
    },
  );

  const timer = setInterval(() => {
    try {
      sweepProposals(app.db, app.hub, Date.now(), app.log);
    } catch (error) {
      app.log.error({ err: error }, "action proposal sweep failed");
    }
  }, SWEEP_INTERVAL_MS);
  timer.unref();

  app.addHook("onClose", async () => {
    clearInterval(timer);
  });
};

export default actionsPlugin;
