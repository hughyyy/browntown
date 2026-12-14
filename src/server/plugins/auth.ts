/**
 * Owner: AUTH — `src/server/auth/**`, `src/server/users/**`,
 * `src/server/sessions/**`, `src/server/cli/**`.
 *
 * Implements: FR-1, FR-2, FR-3, FR-5, FR-6, FR-7, FR-8, FR-39, NFR-12.
 * Registered with prefix `/api`; declare routes below it:
 *   POST   /auth/login            POST /auth/logout
 *   POST   /invites/:code/accept  POST /invites
 *   GET    /me                    PATCH /me
 *   POST   /me/avatar
 *   GET    /users?q=              GET /users/:id
 *   GET    /sessions              DELETE /sessions/:id
 *
 * No auth logic exists yet: this file registers nothing on purpose. The streams
 * after W0 fill it in; `app.ts` must never need editing for that.
 */
import type { FastifyPluginAsync } from "fastify";

const authPlugin: FastifyPluginAsync = async (_app) => {
  // AUTH: register routes here.
};

export default authPlugin;
