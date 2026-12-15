/**
 * Fire-and-forget operator telemetry for failures the server cannot see.
 *
 * Klipy search and browser TTS run in the reader's browser (`D-27`, `D-40`), so
 * only the client knows they failed. `POST /api/client-events` accepts the
 * allowlisted names below plus a short detail string; nothing else may be sent.
 * A failure to report is itself ignored: telemetry never changes what the reader
 * sees, and a lost report must not trigger a sign-out.
 */
import { request } from "./api";

/** Exactly the server's `CLIENT_EVENTS` allowlist. */
export type ClientEventName =
  | "gif.search_failed"
  | "gif.unavailable"
  | "gif.search_ok"
  | "tts.failed"
  | "ws.closed"
  | "media.failed"
  | "ui.error";

const MAX_DETAIL = 200;

/** Sends one report; detail is a short code, never text the reader typed. */
export function reportClientEvent(event: ClientEventName, detail?: string): void {
  if (typeof window === "undefined") return;
  const body: { event: ClientEventName; detail?: string } = { event };
  if (detail !== undefined && detail !== "") body.detail = detail.slice(0, MAX_DETAIL);
  void request("/api/client-events", {
    method: "POST",
    json: body,
    allowUnauthorized: true,
  }).catch(() => undefined);
}
