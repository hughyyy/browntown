/**
 * Owner: REALTIME — `src/server/realtime/**` except `hub.ts` (a W0 contract).
 *
 * Implements: FR-9 (presence), FR-26 (typing), FR-14 (read cursors), `D-34`
 * (dropped sockets on removal), `D-23` / FR-39 (revoked sessions),
 * docs/02-architecture.md §5. Registered with prefix `/`; owns `GET /ws`.
 *
 * The work lives in `realtime/connections.ts` (upgrade, heartbeat, dispatch) and
 * its three services. This file wires them, publishes `app.presence` and tears
 * them down with the app.
 */
import type { FastifyPluginAsync } from "fastify";
import { registerRealtime } from "../realtime/connections.js";

const realtimePlugin: FastifyPluginAsync = async (app) => {
  const realtime = registerRealtime(app);
  app.addHook("onClose", async () => {
    realtime.stop();
  });
};

/**
 * AUTH's REST profile reads `app.presence`, and Fastify hides a plain plugin's
 * decorators from its siblings. `fastify-plugin` is what normally lifts this
 * plugin out of its encapsulation context; the package is not a declared
 * dependency, so the one symbol it sets is set directly. Remove this when the
 * realtime plugin can be wrapped with `fastify-plugin`.
 */
Object.defineProperty(realtimePlugin, Symbol.for("skip-override"), { value: true });

export default realtimePlugin;
