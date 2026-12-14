/**
 * The realtime hub: socket bookkeeping only. Routing (`/ws`), subscription
 * frames and presence belong to the REALTIME stream; this module is the shared
 * contract every producer of a live frame uses.
 *
 * Every send is filtered through the injected predicates — the hub never trusts
 * a socket's own idea of what it may see, and a revoked session is dropped on
 * the next frame (`D-23`, `D-34`, `docs/02-architecture.md` §5).
 */
import type { ServerFrame } from "../../shared/protocol.js";

/** The minimal WS surface the hub needs; `ws`'s `WebSocket` satisfies it. */
export interface HubSocket {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  readonly readyState?: number;
}

export interface HubIdentity {
  userId: number;
  sessionId: number;
}

/** The predicates the hub filters every frame through. */
export interface HubAccess {
  isMember(conversationId: number, userId: number): boolean;
  isActiveSession(sessionId: number): boolean;
}

/** Close code for a socket whose session was revoked (app-defined range). */
export const SESSION_REVOKED_CLOSE_CODE = 4001;
/** Close code for a socket the server could no longer write to. */
export const SOCKET_FAILED_CLOSE_CODE = 1011;

export class Hub {
  private readonly sockets = new Map<HubSocket, HubIdentity>();

  constructor(private readonly access: HubAccess) {}

  /** Number of registered sockets. */
  get size(): number {
    return this.sockets.size;
  }

  register(socket: HubSocket, identity: HubIdentity): void {
    this.sockets.set(socket, identity);
  }

  unregister(socket: HubSocket): void {
    this.sockets.delete(socket);
  }

  /** Sends to members of `conversationId` with a live session. */
  broadcast(conversationId: number, frame: ServerFrame): void {
    const payload = JSON.stringify(frame);
    for (const [socket, identity] of this.sockets) {
      if (!this.sockets.has(socket)) continue; // dropped by an earlier send
      if (!this.access.isActiveSession(identity.sessionId)) {
        this.drop(socket, SESSION_REVOKED_CLOSE_CODE, "session revoked");
        continue;
      }
      if (this.access.isMember(conversationId, identity.userId)) {
        this.send(socket, payload, SOCKET_FAILED_CLOSE_CODE);
      }
    }
  }

  /** Sends to every live socket of one user. */
  toUser(userId: number, frame: ServerFrame): void {
    const payload = JSON.stringify(frame);
    for (const [socket, identity] of this.sockets) {
      if (!this.sockets.has(socket)) continue;
      if (identity.userId !== userId) continue;
      if (!this.access.isActiveSession(identity.sessionId)) {
        this.drop(socket, SESSION_REVOKED_CLOSE_CODE, "session revoked");
        continue;
      }
      this.send(socket, payload, SOCKET_FAILED_CLOSE_CODE);
    }
  }

  /** Drops the sockets of a revoked session immediately (`FR-39`). */
  dropSession(sessionId: number): void {
    for (const [socket, identity] of this.sockets) {
      if (identity.sessionId === sessionId) {
        this.drop(socket, SESSION_REVOKED_CLOSE_CODE, "session revoked");
      }
    }
  }

  /** Drops every socket of a user (removal from a conversation, `D-34`). */
  dropUser(userId: number): void {
    for (const [socket, identity] of this.sockets) {
      if (identity.userId === userId) this.drop(socket, SESSION_REVOKED_CLOSE_CODE, "session revoked");
    }
  }

  /** Distinct user ids with at least one live socket, for presence fan-out. */
  onlineUsers(): number[] {
    const users = new Set<number>();
    for (const [socket, identity] of this.sockets) {
      if (!this.access.isActiveSession(identity.sessionId)) {
        this.drop(socket, SESSION_REVOKED_CLOSE_CODE, "session revoked");
        continue;
      }
      users.add(identity.userId);
    }
    return [...users];
  }

  isOnline(userId: number): boolean {
    for (const [socket, identity] of this.sockets) {
      if (identity.userId !== userId) continue;
      if (!this.access.isActiveSession(identity.sessionId)) {
        this.drop(socket, SESSION_REVOKED_CLOSE_CODE, "session revoked");
        continue;
      }
      return true;
    }
    return false;
  }

  private send(socket: HubSocket, payload: string, failureCode: number): void {
    try {
      socket.send(payload);
    } catch {
      this.drop(socket, failureCode, "send failed");
    }
  }

  private drop(socket: HubSocket, code: number, reason: string): void {
    this.sockets.delete(socket);
    try {
      socket.close(code, reason);
    } catch {
      // Already closed; nothing else to do.
    }
  }
}
