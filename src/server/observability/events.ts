/**
 * Structured operational events for the console log view (`D-44`, `D-49`,
 * `FR-52`).
 *
 * One line per event through the app logger: a stable `event` name plus scalar
 * fields. The pino `msg` repeats the event name and its fields, because
 * `GET /api/admin/logs` renders only `msg` (`AdminLogsPage.vue`) — without it an
 * operator could not reconstruct an action from the console.
 *
 * What never reaches a line:
 * - fields whose name looks like a credential (`token`, `secret`, `password`,
 *   `authorization`, `cookie`), the same rule `admin/log-buffer.ts` applies to
 *   every stored line;
 * - objects and arrays: fields are scalars only, so no message body, prompt or
 *   provider response can be passed by accident;
 * - a full IP: a field named `ip` (or `*Ip`) is masked by `maskIp`, the mask
 *   the pairing screen and the audit log already use.
 */
import { maskIp } from "../auth/pairing.js";

/** Levels pino understands; the first three are the ones events use. */
export type EventLevel = "info" | "warn" | "error";

/** The slice of a pino/fastify logger this module needs. */
export interface EventLogger {
  info?(entry: Record<string, unknown>, message?: string): void;
  warn?(entry: Record<string, unknown>, message?: string): void;
  error?(entry: Record<string, unknown>, message?: string): void;
}

/** Every server-side event name; adding one is a deliberate act. */
export const SERVER_EVENTS = [
  "auth.login.success",
  "auth.login.failed",
  "auth.logout",
  "auth.register",
  "auth.password_change",
  "session.revoked",
  "invite.created",
  "invite.redeemed",
  "invite.revoked",
  "user.updated",
  "user.role_changed",
  "user.deactivated",
  "pairing.code_minted",
  "pairing.opened",
  "pairing.approved",
  "pairing.denied",
  "pairing.claimed",
  "conversation.created",
  "conversation.member_added",
  "conversation.member_removed",
  "conversation.left",
  "conversation.deleted_empty",
  "conversation.owner_transferred",
  "message.sent",
  "message.edited",
  "message.deleted",
  "media.upload",
  "media.rejected",
  "media.served_not_found",
  "transcription.retry",
  "tts.request",
  "tts.failed",
  "agent.run_queued",
  "agent.run_started",
  "agent.run_done",
  "agent.run_failed",
  "budget.exhausted",
  "provider.token_set",
  "provider.token_removed",
  "function.changed",
  "ws.connected",
  "ws.disconnected",
  "http.failure",
  "token.grant",
  "token.spend",
  "token.transfer",
  "poll.created",
  "poll.voted",
  "poll.closed",
  "poll.option_added",
  "pin.added",
  "pin.removed",
  "pin.swapped",
  "flair.updated",
  "flair.suppressed",
  "flair.overwritten",
  "flair.restored",
  "channel.topic_set",
  "channel.background_set",
  "channel.background_cleared",
  "action.created",
  "action.updated",
  "action.proposed",
  "action.applied",
  "action.apply_failed",
  "miniapp.installed",
  "miniapp.updated",
  "miniapp.session_opened",
  "miniapp.joined",
  "miniapp.staked",
  "miniapp.action",
  "miniapp.state",
  "miniapp.settled",
  "miniapp.cancelled",
  "miniapp.settlement_failed",
] as const;

export type ServerEvent = (typeof SERVER_EVENTS)[number];

/**
 * What the browser may report (`POST /api/client-events`). The GIF search runs
 * in the reader's browser (`D-27`), so its outcome is only visible there; the
 * allowlist is the whole vocabulary and an unknown name is refused.
 */
export const CLIENT_EVENTS = [
  "gif.search_failed",
  "gif.unavailable",
  "gif.search_ok",
  "tts.failed",
  "ws.closed",
  "media.failed",
  "ui.error",
] as const;

export type ClientEvent = (typeof CLIENT_EVENTS)[number];

export type EventName = ServerEvent | `client.${ClientEvent}`;

/** A field value: scalar only, by design. */
export type EventValue = string | number | boolean | null;

export type EventFields = Readonly<Record<string, EventValue | undefined>>;

export function isClientEvent(value: string): value is ClientEvent {
  return (CLIENT_EVENTS as readonly string[]).includes(value);
}

/** Same key rule as `admin/log-buffer.ts`; kept here so events never widen it. */
const SECRET_KEY = /token|secret|password|authorization|cookie/i;

/** Keys pino owns; a field must not shadow them and break the JSON line. */
const RESERVED_KEYS = new Set(["level", "time", "msg", "pid", "hostname", "event", "v"]);

/** Longest field kept on a line; anything longer is truncated, never dumped. */
const MAX_FIELD_LENGTH = 200;

function cleanString(value: string): string {
  const flat = value.replace(/[\u0000-\u001f\u007f]/g, " ");
  const chars = Array.from(flat);
  return chars.length <= MAX_FIELD_LENGTH ? flat : `${chars.slice(0, MAX_FIELD_LENGTH).join("")}…`;
}

/** Applies the masking style: secret keys dropped, IP fields masked, scalars only. */
function scrubField(key: string, value: EventValue | undefined): EventValue | undefined {
  if (value === undefined) return undefined;
  if (SECRET_KEY.test(key)) return undefined;
  if (key === "ip" || key.endsWith("Ip")) {
    return typeof value === "string" ? maskIp(value) : undefined;
  }
  if (typeof value === "string") return cleanString(value);
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "boolean") return value;
  return value === null ? null : undefined;
}

function formatValue(value: EventValue): string {
  return typeof value === "string" ? JSON.stringify(value) : String(value);
}

/**
 * Writes one event. `logger` is optional so a service built without one (unit
 * tests, CLI helpers) stays silent instead of failing.
 */
export function emitEvent(
  logger: EventLogger | undefined,
  event: EventName,
  fields: EventFields = {},
  level: EventLevel = "info",
): void {
  const write = logger?.[level] ?? logger?.info ?? logger?.warn ?? logger?.error;
  if (write === undefined) return;

  const payload: Record<string, unknown> = {};
  const parts: string[] = [];
  for (const [key, raw] of Object.entries(fields)) {
    if (RESERVED_KEYS.has(key)) continue;
    const value = scrubField(key, raw);
    if (value === undefined) continue;
    payload[key] = value;
    parts.push(`${key}=${formatValue(value)}`);
  }
  payload.event = event;
  const message = parts.length === 0 ? event : `${event} ${parts.join(" ")}`;
  write.call(logger, payload, message.length > 400 ? `${message.slice(0, 399)}…` : message);
}
