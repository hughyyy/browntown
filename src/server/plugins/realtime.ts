/**
 * Owner: REALTIME — `src/server/realtime/**` except `hub.ts` (a W0 contract).
 *
 * Implements: FR-9 (presence), FR-26 (typing), `D-34` (dropped sockets on
 * removal), `D-23` / FR-39 (revoked sessions), docs/02-architecture.md §5.
 * Registered with prefix `/`; declare the upgrade route here:
 *   GET /ws
 *
 * Uses `app.db`, `app.access`, `app.hub` and `parseClientFrame` from
 * `src/shared/protocol.ts`. No realtime logic exists yet: this file registers
 * nothing on purpose.
 */
import type { FastifyPluginAsync } from "fastify";

const realtimePlugin: FastifyPluginAsync = async (_app) => {
  // REALTIME: register the WebSocket upgrade route here.
};

export default realtimePlugin;
