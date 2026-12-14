/**
 * The single error shape for JSON responses: `{error: {code, message}}`.
 * Domain code throws `AppError`; the app's error handler maps everything else.
 */
import type { ApiErrorBody } from "../shared/types.js";

/** An expected failure with a stable machine code. */
export class AppError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(code: string, message: string, statusCode = 400) {
    super(message);
    this.name = "AppError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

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

export function errorBody(code: string, message: string): ApiErrorBody {
  return { error: { code, message } };
}

/** Maps any thrown value to the status and body the error handler sends. */
export function toApiError(error: unknown): { statusCode: number; body: ApiErrorBody } {
  if (error instanceof AppError) {
    return { statusCode: error.statusCode, body: errorBody(error.code, error.message) };
  }
  const candidate = error as { statusCode?: unknown; code?: unknown; message?: unknown };
  const statusCode =
    typeof candidate?.statusCode === "number" && candidate.statusCode >= 400
      ? candidate.statusCode
      : 500;
  if (statusCode === 500) {
    // Never leak an internal message (SQL text, stack) to the client.
    return { statusCode, body: errorBody("internal", "Internal server error") };
  }
  const code =
    typeof candidate.code === "string" && candidate.code !== ""
      ? candidate.code
      : (DEFAULT_CODES[statusCode] ?? "error");
  const message =
    typeof candidate.message === "string" && candidate.message !== ""
      ? candidate.message
      : (DEFAULT_CODES[statusCode] ?? "Request failed");
  return { statusCode, body: errorBody(code, message) };
}
