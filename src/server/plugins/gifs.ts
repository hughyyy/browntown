/**
 * Owner: MEDIA — the client configuration the GIF picker needs.
 *
 * `D-27` changed (owner): the picker calls Klipy from the browser, so the server
 * no longer proxies search and no longer keeps the key back. This file used to
 * serve `GET /api/gifs/search`; it now serves:
 *
 *   GET /api/config → {gifs: {provider, apiKey, baseUrl, imageHosts}, version}
 *
 * The key is public by design (it ships to the client), so the route
 * needs no session — the composer is reachable before a socket is open and the
 * login page can prefetch it. It is still rate-limited per caller, because it
 * hands out a third-party credential. Without a key it answers 200 with
 * `apiKey: null`, which is the client's signal to hide the GIF tab; it never 503s.
 *
 * `app.ts` registers this module as `gifsPlugin` under `/api`. That name is a
 * registration detail (only `app.ts`, which this stream may not edit, could
 * rename it); the file now carries no GIF search logic.
 */
import type { FastifyPluginAsync } from "fastify";
import { rateLimitKey } from "../media/viewer.js";
import { createProviderService } from "../providers/service.js";

/** What the browser must know to call the provider itself. */
export interface ClientConfig {
  gifs: {
    provider: "klipy";
    /** `null` when the deployment has no key: hide the GIF picker. */
    apiKey: string | null;
    /** Origin only; the client appends Klipy's `/v2/search` and `/v2/featured`. */
    baseUrl: string;
    /** Hosts the client loads GIF media from (CSP `img-src`). */
    imageHosts: string[];
  };
  version: string;
}

const KLIPY_BASE_URL = "https://api.klipy.com";
const KLIPY_IMAGE_HOSTS = [
  "https://static.klipy.com",
  "https://static1.klipy.com",
  "https://static2.klipy.com",
];

/** `60 / minute / caller`: enough for every page load, cheap to serve. */
const CONFIG_RATE_LIMIT = { max: 60, timeWindow: "1 minute", keyGenerator: rateLimitKey };

const gifsPlugin: FastifyPluginAsync = async (app) => {
  // The console is the source of truth (`D-44`): a key saved there wins over the
  // deployment's environment variable, so rotating it needs no redeploy.
  const providers = createProviderService(app.db, { tokenKey: app.config.tokenEncKey });

  app.get("/config", { config: { rateLimit: CONFIG_RATE_LIMIT } }, async () => {
    const stored = providers.readToken("klipy");
    const body: ClientConfig = {
      gifs: {
        provider: "klipy",
        apiKey: stored ?? app.config.klipyApiKey,
        baseUrl: KLIPY_BASE_URL,
        imageHosts: [...KLIPY_IMAGE_HOSTS],
      },
      version: app.config.version,
    };
    return body;
  });
};

export default gifsPlugin;
