/**
 * The one way the client talks to the server (`docs/02` §4).
 *
 * - Same-origin fetch with the session cookie (`credentials: "include"`).
 * - JSON in, JSON out; `{error: {code, message}}` becomes a typed `ApiError`.
 * - A 401 notifies the session store exactly once per streak, so a burst of
 *   parallel requests cannot stack redirects (`FR-2`).
 * - Abortable: pass a `signal`; aborts reject with the original `AbortError`
 *   so callers can tell "cancelled" from "failed".
 */

/** Every non-2xx answer, and network failure (`status` 0). */
export class ApiError extends Error {
  /** HTTP status, or 0 when the request never reached the server. */
  readonly status: number;
  /** Stable machine code from the server (`unauthorized`, `validation`, …). */
  readonly code: string;
  /** Seconds (or an HTTP date) from a 429, when the server supplied one. */
  readonly retryAfter: number | string | null;

  constructor(
    status: number,
    code: string,
    message: string,
    retryAfter: number | string | null = null,
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

export interface RequestOptions {
  method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  /** Serialised as JSON. */
  json?: unknown;
  /** Sent as multipart; the browser sets the boundary. */
  form?: FormData;
  signal?: AbortSignal;
  /** Extra request headers (e.g. the pairing `x-pairing-secret`). */
  headers?: Record<string, string>;
  /**
   * A 401 is a normal answer here, not a lost session: login, invite accept and
   * the `GET /api/me` probe. Such calls never trigger the global sign-out.
   */
  allowUnauthorized?: boolean;
}

let unauthorizedHandler: (() => void) | null = null;
let unauthorizedNotified = false;

/** Registers the one handler that reacts to a lost session (the router). */
export function onUnauthorized(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

export function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError";
}

async function readBody(response: Response): Promise<unknown> {
  const text = await response.text();
  if (text === "") return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

function toApiError(response: Response, payload: unknown): ApiError {
  const body = payload as
    | {
        error?: { code?: unknown; message?: unknown; retryAfter?: unknown };
        retryAfter?: unknown;
      }
    | undefined;
  const code =
    typeof body?.error?.code === "string" && body.error.code !== ""
      ? body.error.code
      : `http_${response.status}`;
  const message =
    typeof body?.error?.message === "string" && body.error.message !== ""
      ? body.error.message
      : `Request failed (${response.status}).`;
  const rawRetry = body?.error?.retryAfter ?? body?.retryAfter ?? response.headers.get("retry-after");
  const retryAfter =
    typeof rawRetry === "number" && Number.isFinite(rawRetry)
      ? rawRetry
      : typeof rawRetry === "string" && rawRetry.trim() !== ""
        ? Number.isFinite(Number(rawRetry))
          ? Number(rawRetry)
          : rawRetry
        : null;
  return new ApiError(response.status, code, message, retryAfter);
}

/** One request. `path` is same-origin, e.g. `/api/me`. */
export async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { method = "GET", json, form, signal, allowUnauthorized = false, headers: extra } = options;

  const headers = new Headers({ accept: "application/json", ...extra });
  let body: BodyInit | undefined;
  if (json !== undefined) {
    headers.set("content-type", "application/json");
    body = JSON.stringify(json);
  } else if (form !== undefined) {
    body = form;
  }

  let response: Response;
  try {
    response = await fetch(path, { method, headers, body, credentials: "include", signal });
  } catch (error) {
    if (isAbortError(error)) throw error;
    throw new ApiError(0, "network", "Can't reach the server. Check your connection.");
  }

  if (response.status === 401 && !allowUnauthorized && !unauthorizedNotified) {
    unauthorizedNotified = true;
    unauthorizedHandler?.();
  }
  if (response.ok) unauthorizedNotified = false;

  const payload = await readBody(response);
  if (!response.ok) throw toApiError(response, payload);
  return payload as T;
}
