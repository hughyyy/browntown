/**
 * Owner: MEDIA — `src/server/gifs/**`.
 *
 * Implements: FR-18, `D-27` (Klipy behind a `GifProvider` adapter; the key
 * stays server-side in `KLIPY_API_KEY`, never in a response).
 * Registered with prefix `/api`; declare the route below it:
 *   GET /gifs/search?q=
 *
 * No GIF logic exists yet: this file registers nothing on purpose.
 */
import type { FastifyPluginAsync } from "fastify";

const gifsPlugin: FastifyPluginAsync = async (_app) => {
  // MEDIA: register the GIF search route here.
};

export default gifsPlugin;
