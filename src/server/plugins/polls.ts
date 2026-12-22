/**
 * Owner: POLLS — `src/server/polls/**`, `src/server/plugins/polls.ts`.
 *
 * Implements: FR-53, FR-54. Registered with prefix `/api`; routes:
 *   POST /conversations/:id/polls
 *   GET  /conversations/:id/polls
 *   GET  /polls/:id
 *   POST /polls/:id/votes
 *   POST /polls/:id/options
 *   POST /polls/:id/close
 *
 * Every route requires the session cookie and re-checks group membership in the
 * service. A 30-second sweep closes expired polls; it is unref'd and cleared on
 * app close.
 */
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { caller, originGuard, requireUser } from "../auth/guard.js";
import { AppError } from "../errors.js";
import {
  addOption,
  closeExpired,
  closePoll,
  createPoll,
  getPoll,
  listPolls,
  vote,
} from "../polls/service.js";

const SWEEP_INTERVAL_MS = 30_000;

function routeId(value: string): number {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) {
    throw new AppError("not_found", "Not found", 404);
  }
  return id;
}

const createPollSchema = z.strictObject({
  kind: z.enum(["yes_no", "fixed", "open"]),
  choice: z.enum(["single", "multiple"]),
  question: z.string(),
  options: z.array(z.string()).optional(),
  durationHours: z.number().optional(),
});

const voteSchema = z.strictObject({
  optionIds: z.array(z.number().int()),
});

const addOptionSchema = z.strictObject({
  label: z.string(),
});

const pollsPlugin: FastifyPluginAsync = async (app) => {
  app.addHook("onRequest", originGuard);
  app.addHook("preHandler", requireUser);

  app.post<{ Params: { id: string }; Body: unknown }>(
    "/conversations/:id/polls",
    async (request, reply) => {
      const { id: userId } = caller(request);
      const conversationId = routeId(request.params.id);
      const body = createPollSchema.parse(request.body);
      const poll = createPoll(
        app.db,
        app.hub,
        {
          conversationId,
          createdBy: userId,
          kind: body.kind,
          choice: body.choice,
          question: body.question,
          ...(body.options === undefined ? {} : { options: body.options }),
          ...(body.durationHours === undefined ? {} : { durationHours: body.durationHours }),
        },
        app.log,
      );
      return reply.code(201).send({ poll });
    },
  );

  app.get<{ Params: { id: string } }>(
    "/conversations/:id/polls",
    async (request) => {
      const { id: userId } = caller(request);
      const conversationId = routeId(request.params.id);
      return { polls: listPolls(app.db, userId, conversationId) };
    },
  );

  app.get<{ Params: { id: string } }>("/polls/:id", async (request) => {
    const { id: userId } = caller(request);
    return { poll: getPoll(app.db, userId, routeId(request.params.id)) };
  });

  app.post<{ Params: { id: string }; Body: unknown }>(
    "/polls/:id/votes",
    async (request) => {
      const { id: userId } = caller(request);
      const pollId = routeId(request.params.id);
      const body = voteSchema.parse(request.body);
      return { poll: vote(app.db, app.hub, userId, pollId, body.optionIds, app.log) };
    },
  );

  app.post<{ Params: { id: string }; Body: unknown }>(
    "/polls/:id/options",
    async (request) => {
      const { id: userId } = caller(request);
      const pollId = routeId(request.params.id);
      const body = addOptionSchema.parse(request.body);
      return { poll: addOption(app.db, app.hub, userId, pollId, body.label, app.log) };
    },
  );

  app.post<{ Params: { id: string } }>("/polls/:id/close", async (request) => {
    const { id: userId } = caller(request);
    const pollId = routeId(request.params.id);
    return { poll: closePoll(app.db, app.hub, userId, pollId, app.log) };
  });

  const timer = setInterval(() => {
    try {
      closeExpired(app.db, app.hub, Date.now(), app.log);
    } catch (error) {
      app.log.error({ err: error }, "poll sweep failed");
    }
  }, SWEEP_INTERVAL_MS);
  timer.unref();

  app.addHook("onClose", async () => {
    clearInterval(timer);
  });
};

export default pollsPlugin;
