/**
 * Owner: CHAT-SERVER — `src/server/conversations/**`, `src/server/messages/**`,
 * `src/server/search/**`.
 *
 * Implements: FR-10 … FR-16, FR-23 … FR-25, FR-27 … FR-31, FR-40, NFR-3.
 * Registered with prefix `/api`; declare routes below it:
 *   GET    /conversations                  POST /conversations
 *   PATCH  /conversations/:id
 *   GET    /conversations/:id/messages?before=
 *   POST   /conversations/:id/messages
 *   PATCH  /messages/:id                   DELETE /messages/:id
 *   POST   /messages/:id/reactions
 *   GET    /channels
 *   GET    /search?q=
 *
 * No conversation logic exists yet: this file registers nothing on purpose.
 */
import type { FastifyPluginAsync } from "fastify";

const conversationsPlugin: FastifyPluginAsync = async (_app) => {
  // CHAT-SERVER: register routes here.
};

export default conversationsPlugin;
