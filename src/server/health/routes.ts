/**
 * `GET /healthz` — liveness plus a real database round trip (`D-19`).
 * The compose healthcheck and the workstation probe both hit this route.
 */
import type { FastifyPluginAsync } from "fastify";

const healthRoutes: FastifyPluginAsync = async (app) => {
  app.get("/healthz", async (_request, reply) => {
    try {
      app.db.get("SELECT 1 AS ok");
      return { ok: true, db: "ok", version: app.config.version };
    } catch (error) {
      app.log.error({ err: error }, "health check: database unreachable");
      return reply.code(503).send({ ok: false, db: "error", version: app.config.version });
    }
  });
};

export default healthRoutes;
