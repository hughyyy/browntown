/**
 * The one WebSocket per session (`docs/02` §5, `FR-35`).
 *
 * - JSON frames typed by `src/shared/protocol.ts`; anything that does not parse
 *   is dropped, never trusted.
 * - Reconnect with exponential backoff, 1 s → 30 s, plus jitter.
 * - `session.revoked` ends the session (the chat surface routes to /login).
 * - Close 4001 without that frame is a removal from a conversation (`D-34`):
 *   the session is still valid, so the socket reconnects and state is refreshed.
 * - Visibility changes are reported, because presence is derived from them.
 */
import { readonly, ref } from "vue";
import {
  serverFrameSchema,
  type ClientFrame,
  type ServerFrame,
} from "../../shared/protocol";
import type { ConnectionState } from "./types";

const FIRST_DELAY_MS = 1_000;
const MAX_DELAY_MS = 30_000;
const BACKOFF_JITTER_MS = 250;

export interface RealtimeHooks {
  /** Socket is usable again; `reconnected` is true after any earlier close. */
  onOpen(reconnected: boolean): void;
  onFrame(frame: ServerFrame): void;
  /** The session was revoked; the caller signs out and routes to /login. */
  onRevoked(): void;
  /** A close 4001 that was *not* a revoked session: likely removal (`D-34`). */
  onDropped(): void;
}

const connection = ref<ConnectionState>("offline");
const attempt = ref(0);

let hooks: RealtimeHooks | null = null;
let socket: WebSocket | null = null;
let reconnectTimer = 0;
let stopped = true;
let revoked = false;
let openedBefore = false;
let visibilityBound = false;

/** Connection state for the banner and the composer's disabled copy. */
export const connectionState = readonly(connection);
/** Current backoff attempt, for diagnostics only. */
export const reconnectAttempt = readonly(attempt);

function socketUrl(): string {
  const scheme = window.location.protocol === "https:" ? "wss" : "ws";
  return `${scheme}://${window.location.host}/ws`;
}

function sendPresence(): void {
  sendFrame({ t: "presence", state: document.visibilityState === "hidden" ? "away" : "online" });
}

function onVisibilityChange(): void {
  if (!stopped) sendPresence();
}

function scheduleReconnect(): void {
  if (stopped || revoked) return;
  clearTimeout(reconnectTimer);
  const base = Math.min(MAX_DELAY_MS, FIRST_DELAY_MS * 2 ** attempt.value);
  const delay = base + Math.floor(Math.random() * BACKOFF_JITTER_MS);
  attempt.value += 1;
  connection.value = "reconnecting";
  reconnectTimer = window.setTimeout(connect, delay);
}

function connect(): void {
  if (stopped || revoked || socket !== null) return;
  connection.value = openedBefore ? "reconnecting" : "connecting";
  let next: WebSocket;
  try {
    next = new WebSocket(socketUrl());
  } catch {
    scheduleReconnect();
    return;
  }
  socket = next;

  next.onopen = () => {
    attempt.value = 0;
    connection.value = "open";
    const reconnected = openedBefore;
    openedBefore = true;
    sendPresence();
    hooks?.onOpen(reconnected);
  };

  next.onmessage = (event: MessageEvent) => {
    if (typeof event.data !== "string") return;
    let payload: unknown;
    try {
      payload = JSON.parse(event.data) as unknown;
    } catch {
      return;
    }
    const parsed = serverFrameSchema.safeParse(payload);
    if (!parsed.success) return;
    const frame = parsed.data;
    if (frame.t === "session.revoked") {
      revoked = true;
      clearTimeout(reconnectTimer);
      hooks?.onRevoked();
      try {
        next.close(1000, "session revoked");
      } catch {
        // Already closing.
      }
      connection.value = "offline";
      return;
    }
    hooks?.onFrame(frame);
  };

  next.onclose = (event: CloseEvent) => {
    if (socket === next) socket = null;
    if (stopped || revoked) return;
    if (event.code === 4001) hooks?.onDropped();
    scheduleReconnect();
  };

  next.onerror = () => {
    // `close` always follows; nothing to log that the banner does not show.
  };
}

/** Sends a validated client frame; false when the socket is not open. */
export function sendFrame(frame: ClientFrame): boolean {
  if (socket === null || socket.readyState !== WebSocket.OPEN) return false;
  try {
    socket.send(JSON.stringify(frame));
    return true;
  } catch {
    return false;
  }
}

/** Starts (or keeps) the session's one socket. */
export function startRealtime(next: RealtimeHooks): void {
  hooks = next;
  if (!stopped) return;
  stopped = false;
  revoked = false;
  attempt.value = 0;
  if (!visibilityBound) {
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("online", onOnline);
    visibilityBound = true;
  }
  connect();
}

function onOnline(): void {
  if (stopped || revoked || socket !== null) return;
  attempt.value = 0;
  connect();
}

/** Closes the socket and stops reconnecting (route change, sign-out). */
export function stopRealtime(): void {
  stopped = true;
  // `openedBefore` survives: returning to the chat after another page is a
  // reconnect, and the store has to close the gap with `after=`.

  clearTimeout(reconnectTimer);
  if (visibilityBound) {
    document.removeEventListener("visibilitychange", onVisibilityChange);
    window.removeEventListener("online", onOnline);
    visibilityBound = false;
  }
  const current = socket;
  socket = null;
  if (current !== null) {
    try {
      current.close(1000, "client navigating");
    } catch {
      // Already gone.
    }
  }
  connection.value = "offline";
  hooks = null;
}
