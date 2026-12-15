/**
 * `http.failure`: one line for every response the app answers with status >= 400.
 *
 * Registered on the root instance (`app.ts`, before or after the route plugins;
 * root hooks cover both) so the report is complete: route pattern (never the
 * URL, which carries invite and pairing codes), status, the stable `error.code`
 * from the response body and Fastify's request id. Successful responses emit
 * nothing — Fastify's own access log already covers them.
 *
 * The code is read from the serialised body in `onSend`, because the error
 * handler and the 404 handler both answer with `{error:{code,message}}` and
 * neither exposes the code afterwards. Streams (media) are never parsed.
 */
import type { FastifyPluginAsync } from "fastify";
import { emitEvent } from "../observability/events.js";

/** Mirrors `errors.ts`'s defaults for responses with no `error.code`. */
const DEFAULT_CODES: Record<number, string> = {
  400: "bad_request",
  401: "unauthorized",
  403: "forbidden",
  404: "not_found",
  405: "method_not_allowed",
  409: "conflict",
  413: "payload_too_large",
  415: "unsupported_media_type",
  429: "rate_limited",
  500: "internal",
  503: "unavailable",
};

const FAILURE_CODE = Symbol("btFailureCode");

interface FailureRequest {
  [FAILURE_CODE]?: string;
}

function codeFromPayload(payload: string, status: number): string {
  try {
    const body: unknown = JSON.parse(payload);
    if (typeof body === "object" && body !== null && "error" in body) {
      const error = (body as { error?: unknown }).error;
      if (typeof error === "object" && error !== null && "code" in error) {
        const code = (error as { code?: unknown }).code;
        if (typeof code === "string" && code !== "") return code;
      }
    }
  } catch {
    // A non-JSON error body (proxy, static handler): fall back to the status.
  }
  return DEFAULT_CODES[status] ?? "error";
}

const observabilityPlugin: FastifyPluginAsync = async (app) => {
  app.addHook("onSend", async (request, reply, payload) => {
    if (reply.statusCode >= 400 && typeof payload === "string") {
      (request as FailureRequest)[FAILURE_CODE] = codeFromPayload(payload, reply.statusCode);
    }
    return payload;
  });

  app.addHook("onResponse", async (request, reply) => {
    if (reply.statusCode < 400) return;
    const code =
      (request as FailureRequest)[FAILURE_CODE] ?? (DEFAULT_CODES[reply.statusCode] ?? "error");
    emitEvent(
      request.log,
      "http.failure",
      {
        status: reply.statusCode,
        method: request.method,
        route: request.routeOptions.url ?? "unmatched",
        code,
        requestId: String(request.id),
      },
      reply.statusCode >= 500 ? "error" : "warn",
    );
  });
};

// Run in the parent context, so the hooks cover every route instead of being
// encapsulated with this plugin. `fastify-plugin` sets this same symbol; using
// it directly keeps `fastify-plugin` out of the dependency graph.
Object.defineProperty(observabilityPlugin, Symbol.for("skip-override"), { value: true });

export default observabilityPlugin;
