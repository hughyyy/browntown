/**
 * The live connection: `GET /ws` upgrade, session resolution, the heartbeat and
 * frame dispatch to presence/typing/reads.
 *
 * Upgrade path: the `bt_session` cookie is resolved by AUTH's session service
 * (`readSessionToken` → `resolveSession`), the same path every REST route takes,
 * so a revoked, expired or deactivated session is rejected with a plain 401
 * before any upgrade happens. The hub re-checks `isActiveSession` on every send.
 *
 * Once upgraded the socket is wrapped before it reaches the hub. The wrapper is
 * what makes "send the frame, then close" possible: whenever the hub (or the
 * AUTH revoke endpoint through `hub.dropSession`) closes a socket with
 * `SESSION_REVOKED_CLOSE_CODE`, the wrapper writes `{t:'session.revoked'}` first.
 * A 25 s sweep applies the hub's session predicate to every live socket, so a
 * revocation AUTH forgets to announce is still enforced within one interval.
 *
 * Heartbeat: a native ping every 25 s; a socket whose last pong is older than
 * 60 s is terminated. These are transport-level frames — the JSON protocol has
 * no ping frame and gains none.
 */
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { RawData, WebSocket } from "ws";
import { parseClientFrame, type ServerFrame } from "../../shared/protocol.js";
import { readSessionToken, SESSION_COOKIE } from "../auth/cookie.js";
import { errorBody } from "../errors.js";
import { emitEvent } from "../observability/events.js";
import { resolveSession } from "../sessions/service.js";
import {
  SESSION_REVOKED_CLOSE_CODE,
  type HubIdentity,
  type HubSocket,
} from "./hub.js";
import {
  createPresence,
  DEFAULT_PRESENCE_TIMINGS,
  TEST_PRESENCE_TIMINGS,
} from "./presence.js";
import { createReads } from "./reads.js";
import { createRecording } from "./recording.js";
import { createTyping } from "./typing.js";

/** Native WS ping cadence; Cloudflare drops sockets that look idle. */
const HEARTBEAT_INTERVAL_MS = 25_000;

/** A socket that has not ponged for this long is dead. */
const PONG_TIMEOUT_MS = 60_000;

/** `WebSocket.OPEN`, without a runtime import of the transitive `ws` package. */
const WS_OPEN = 1;

/** Stable reason codes for `ws.disconnected`; unlisted codes stay numeric. */
function closeReason(code: number): string {
  switch (code) {
    case 1000:
      return "normal";
    case 1001:
      return "going_away";
    case 1006:
      return "abnormal";
    case 4001:
      return "session_revoked";
    case 4401:
      return "unauthorized";
    default:
      return `code_${code}`;
  }
}

export interface RealtimeHandle {
  /** Clears timers and closes the sockets this registration owns. */
  stop(): void;
}

/** Identity resolved by the pre-upgrade hook, handed to the ws handler. */
const upgradeIdentities = new WeakMap<FastifyRequest, HubIdentity>();

/**
 * The socket the hub sees. It owns the one frame the hub cannot send itself:
 * when a 4001 close is the end of a dead session, the client is told why first.
 */
class UpgradedSocket implements HubSocket {
  private closed = false;

  constructor(
    private readonly socket: WebSocket,
    private readonly sessionId: number,
    private readonly sessionIsActive: () => boolean,
  ) {}

  send(data: string): void {
    if (this.socket.readyState !== WS_OPEN) throw new Error("socket is closed");
    this.socket.send(data);
  }

  close(code?: number, reason?: string): void {
    if (this.closed) return;
    this.closed = true;
    // `dropUser` (removal from a group, D-34) also closes with 4001, but that
    // session is still usable — only a genuinely dead session gets the frame.
    if (code === SESSION_REVOKED_CLOSE_CODE && !this.sessionIsActive()) {
      this.sendQuietly({ t: "session.revoked", sessionId: this.sessionId });
    }
    try {
      this.socket.close(code, reason);
    } catch {
      // Already closing; the close event still arrives.
    }
  }

  private sendQuietly(frame: ServerFrame): void {
    try {
      if (this.socket.readyState === WS_OPEN) this.socket.send(JSON.stringify(frame));
    } catch {
      // The close code alone still carries the revocation.
    }
  }
}

interface LiveConnection {
  socket: WebSocket;
  adapter: UpgradedSocket;
  identity: HubIdentity;
  lastPongAt: number;
}

/**
 * Registers `GET /ws` and starts the presence and heartbeat timers. The caller
 * (`plugins/realtime.ts`) owns `stop()` through an `onClose` hook.
 */
export function registerRealtime(app: FastifyInstance): RealtimeHandle {
  const presence = createPresence({
    db: app.db,
    hub: app.hub,
    timings:
      app.config.nodeEnv === "test" ? TEST_PRESENCE_TIMINGS : DEFAULT_PRESENCE_TIMINGS,
  });
  // REST profile reads (`GET /me`, `/users/:id`) ask this service for `away`.
  app.decorate("presence", presence);
  const typing = createTyping({ db: app.db, access: app.access, hub: app.hub });
  const reads = createReads({ db: app.db, access: app.access, hub: app.hub });
  const recording = createRecording({ db: app.db, access: app.access, hub: app.hub });
  const connections = new Set<LiveConnection>();

  app.get(
    "/ws",
    {
      websocket: true,
      preValidation: async (request, reply) => {
        const identity = resolveIdentity(app, request);
        if (identity === null) {
          reply.code(401).send(errorBody("unauthorized", "Sign in required"));
          return;
        }
        upgradeIdentities.set(request, identity);
      },
    },
    (socket, request) => {
      const identity = upgradeIdentities.get(request);
      upgradeIdentities.delete(request);
      if (identity === undefined) {
        // Unreachable: the pre-upgrade hook rejects first. Close anyway.
        socket.close(4401, "unauthorized");
        return;
      }

      const adapter = new UpgradedSocket(socket, identity.sessionId, () =>
        app.access.isActiveSession(identity.sessionId),
      );
      const live: LiveConnection = {
        socket,
        adapter,
        identity,
        lastPongAt: Date.now(),
      };
      connections.add(live);
      app.hub.register(adapter, identity);

      try {
        adapter.send(
          JSON.stringify({
            t: "hello",
            userId: identity.userId,
            serverTime: Date.now(),
          } satisfies ServerFrame),
        );
      } catch {
        connections.delete(live);
        app.hub.unregister(adapter);
        socket.terminate();
        return;
      }

      // After `hello`, so the client's first frame is never a presence event.
      presence.connected(identity.userId);
      emitEvent(app.log, "ws.connected", {
        userId: identity.userId,
        sessionId: identity.sessionId,
      });

      let cleaned = false;
      const cleanup = (reason: string): void => {
        if (cleaned) return;
        cleaned = true;
        connections.delete(live);
        app.hub.unregister(adapter);
        presence.disconnected(identity.userId);
        emitEvent(app.log, "ws.disconnected", {
          userId: identity.userId,
          sessionId: identity.sessionId,
          reason,
        });
      };

      socket.on("pong", () => {
        live.lastPongAt = Date.now();
      });

      socket.on("message", (data: RawData) => {
        const frame = parseClientFrame(toBuffer(data));
        if (frame === null) return;
        try {
          // A revoked session gets no more cooperative frames: close it with
          // the reason the client needs, one last time.
          if (!app.access.isActiveSession(identity.sessionId)) {
            adapter.close(SESSION_REVOKED_CLOSE_CODE, "session revoked");
            return;
          }
          switch (frame.t) {
            case "presence":
              presence.reportVisibility(identity.userId, frame.state);
              break;
            case "typing":
              presence.activity(identity.userId);
              typing.handle(identity.userId, frame.conversationId);
              break;
            case "recording":
              presence.activity(identity.userId);
              recording.handle(identity.userId, frame.conversationId, frame.active);
              break;
            case "read":
              presence.activity(identity.userId);
              reads.handle(identity.userId, frame.conversationId, frame.messageId);
              break;
          }
        } catch (error) {
          // A frame handler must never take the process down.
          app.log.error(
            { err: error, userId: identity.userId },
            "realtime frame failed",
          );
        }
      });

      socket.on("close", (code) => cleanup(closeReason(code)));
      socket.on("error", (error) => {
        app.log.debug({ err: error, userId: identity.userId }, "websocket error");
        cleanup("error");
      });
    },
  );

  const heartbeat = setInterval(() => {
    const at = Date.now();
    for (const live of connections) {
      // Backstop for a revocation no one announced: the hub's own predicate.
      if (!app.access.isActiveSession(live.identity.sessionId)) {
        live.adapter.close(SESSION_REVOKED_CLOSE_CODE, "session revoked");
        continue;
      }
      if (at - live.lastPongAt > PONG_TIMEOUT_MS) {
        live.socket.terminate();
        continue;
      }
      try {
        live.socket.ping();
      } catch {
        live.socket.terminate();
      }
    }
  }, HEARTBEAT_INTERVAL_MS);
  heartbeat.unref();

  presence.start();

  return {
    stop(): void {
      clearInterval(heartbeat);
      presence.stop();
      for (const live of connections) {
        try {
          live.socket.close(1001, "server shutting down");
        } catch {
          // Already gone.
        }
      }
      connections.clear();
    },
  };
}

/**
 * Resolves the upgrade's cookie to a live session through AUTH's service.
 * `null` means "reject with 401"; the caller has already sent the response by
 * the time a socket exists.
 */
function resolveIdentity(
  app: FastifyInstance,
  request: FastifyRequest,
): HubIdentity | null {
  const token = readSessionToken(request.cookies?.[SESSION_COOKIE]);
  if (token === null) return null;
  const live = resolveSession(app.db, token);
  if (live === null) return null;
  return { userId: live.user.id, sessionId: live.session.id };
}

function toBuffer(data: RawData): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  return Buffer.from(data);
}
