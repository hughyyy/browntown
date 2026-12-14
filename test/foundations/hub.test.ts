/**
 * Hub routing with fake sockets: frames reach members only, revoked sessions are
 * dropped immediately, and unregistered sockets stop receiving.
 */
import assert from "node:assert/strict";
import test from "node:test";
import type { ServerFrame } from "../../src/shared/protocol.js";
import { Hub, SESSION_REVOKED_CLOSE_CODE, type HubSocket } from "../../src/server/realtime/hub.js";

class FakeSocket implements HubSocket {
  readonly sent: string[] = [];
  closed: { code?: number; reason?: string } | null = null;

  send(data: string): void {
    this.sent.push(data);
  }

  close(code?: number, reason?: string): void {
    this.closed = { code, reason };
  }

  frames(): unknown[] {
    return this.sent.map((payload) => JSON.parse(payload));
  }
}

/** Membership and revocation live in sets, so each test can shape them. */
function makeAccess(conversations: Record<number, number[]>, revoked: number[] = []) {
  const members = new Map<number, number[]>(Object.entries(conversations).map(([id, users]) => [Number(id), users]));
  const revokedSessions = new Set(revoked);
  return {
    members,
    revokedSessions,
    isMember(conversationId: number, userId: number): boolean {
      return members.get(conversationId)?.includes(userId) ?? false;
    },
    isActiveSession(sessionId: number): boolean {
      return !revokedSessions.has(sessionId);
    },
  };
}

const FRAME: ServerFrame = { t: "message.deleted", conversationId: 5, messageId: 9 };

test("broadcast reaches members of the conversation only", () => {
  const access = makeAccess({ 5: [1, 2] });
  const hub = new Hub(access);
  const one = new FakeSocket();
  const two = new FakeSocket();
  const outsider = new FakeSocket();
  hub.register(one, { userId: 1, sessionId: 10 });
  hub.register(two, { userId: 2, sessionId: 20 });
  hub.register(outsider, { userId: 3, sessionId: 30 });

  hub.broadcast(5, FRAME);

  assert.deepEqual(one.frames(), [FRAME]);
  assert.deepEqual(two.frames(), [FRAME]);
  assert.equal(outsider.sent.length, 0);
  assert.equal(hub.size, 3);
});

test("a revoked session is dropped, not sent to", () => {
  const access = makeAccess({ 5: [1, 2] }, [20]);
  const hub = new Hub(access);
  const one = new FakeSocket();
  const two = new FakeSocket();
  hub.register(one, { userId: 1, sessionId: 10 });
  hub.register(two, { userId: 2, sessionId: 20 });

  hub.broadcast(5, FRAME);

  assert.deepEqual(one.frames(), [FRAME]);
  assert.equal(two.sent.length, 0);
  assert.equal(two.closed?.code, SESSION_REVOKED_CLOSE_CODE);
  assert.equal(two.closed?.reason, "session revoked");
  assert.equal(hub.size, 1);
});

test("toUser reaches every socket of that user", () => {
  const access = makeAccess({});
  const hub = new Hub(access);
  const phone = new FakeSocket();
  const laptop = new FakeSocket();
  const other = new FakeSocket();
  hub.register(phone, { userId: 7, sessionId: 70 });
  hub.register(laptop, { userId: 7, sessionId: 71 });
  hub.register(other, { userId: 8, sessionId: 80 });

  const frame: ServerFrame = { t: "session.revoked", sessionId: 71 };
  hub.toUser(7, frame);

  assert.deepEqual(phone.frames(), [frame]);
  assert.deepEqual(laptop.frames(), [frame]);
  assert.equal(other.sent.length, 0);
});

test("dropSession closes only that session", () => {
  const access = makeAccess({});
  const hub = new Hub(access);
  const first = new FakeSocket();
  const second = new FakeSocket();
  hub.register(first, { userId: 1, sessionId: 10 });
  hub.register(second, { userId: 1, sessionId: 11 });

  hub.dropSession(10);

  assert.equal(first.closed?.code, SESSION_REVOKED_CLOSE_CODE);
  assert.equal(second.closed, null);
  assert.equal(hub.size, 1);
  assert.equal(hub.isOnline(1), true);
});

test("unregister stops delivery and onlineUsers tracks live sockets", () => {
  const access = makeAccess({});
  const hub = new Hub(access);
  const socket = new FakeSocket();
  hub.register(socket, { userId: 4, sessionId: 40 });
  assert.deepEqual(hub.onlineUsers(), [4]);
  assert.equal(hub.isOnline(4), true);

  hub.unregister(socket);
  assert.deepEqual(hub.onlineUsers(), []);
  assert.equal(hub.isOnline(4), false);

  hub.toUser(4, FRAME);
  assert.equal(socket.sent.length, 0);
});
