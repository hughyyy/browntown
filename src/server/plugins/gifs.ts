/**
 * Owner: MEDIA — `src/server/gifs/**`.
 *
 * Implements: FR-18, `D-27` (Klipy behind a `GifProvider` adapter; the key
 * stays server-side in `KLIPY_API_KEY`, never in a response).
 * Registered with prefix `/api`:
 *   GET /gifs/search?q=&cursor=
 *
 * An empty `q` returns Klipy's trending page, which is what the composer shows
 * before anything is typed. Authentication is AUTH's guard, as everywhere else
 * under `/api`.
 */
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { originGuard, requireUser } from "../auth/guard.js";
import { createKlipyProvider } from "../gifs/provider.js";
import { rateLimitKey } from "../media/viewer.js";

const gifsQuery = z.object({
  q: z.string().trim().max(100).optional(),
  cursor: z.string().trim().max(200).optional(),
});

/** `30 / minute / user` (`docs/02` §8). */
const GIF_SEARCH_RATE_LIMIT = { max: 30, timeWindow: "1 minute", keyGenerator: rateLimitKey };

const gifsPlugin: FastifyPluginAsync = async (app) => {
  app.addHook("onRequest", originGuard);
  app.addHook("preHandler", requireUser);

  const provider = createKlipyProvider({ apiKey: app.config.klipyApiKey });

  app.get<{ Querystring: { q?: string; cursor?: string } }>(
    "/gifs/search",
    { config: { rateLimit: GIF_SEARCH_RATE_LIMIT } },
    async (request) => {
      const { q, cursor } = gifsQuery.parse(request.query);
      return q === undefined || q === "" ? provider.trending(cursor) : provider.search(q, cursor);
    },
  );
};

export default gifsPlugin;
