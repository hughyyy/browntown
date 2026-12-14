/**
 * `GET /ws` through the real server: upgrade auth, the hello frame, typing
 * throttling and membership, the monotonic read cursor, presence transitions and
 * session revocation. Every test runs a real `app.listen(0)` and a `ws` client —
 * no mocked transport, no hub internals.
 */
import assert from "node:assert/strict";
import test from "node:test";
import WebSocket from "ws";
import { SESSION_COOKIE } from "../../src/server/auth/cookie.js";
import {
  addMessage,
  createChannel,
  createDm,
  createSelfConversation,
  openSocket,
  seedUser,
  sleep,
  startHarness,
  type RealtimeHarness,
  type SeededUser,
  type WsClient,
} from "./helpers.js";

function upgradeStatus(url: string, cookie: string | null): Promise<number> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(
      url,
      cookie === null ? {} : { headers: { cookie } },
    );
    socket.once("unexpected-response", (_request, response) => {
      const status = response.statusCode ?? 0;
      response.resume();
      socket.terminate();
      resolve(status);
    });
    socket.once("open", () => {
      socket.terminate();
      reject(new Error("upgrade succeeded without a live session"));
    });
    socket.once("error", reject);
  });
}

/** Opens a socket and drains its `hello`, leaving presence frames queued. */
async function connect(harness: RealtimeHarness, user: SeededUser): Promise<WsClient> {
  const client = await openSocket(harness.url, user.token);
  await client.waitFor("hello");
  return client;
}

function readCursor(harness: RealtimeHarness, conversationId: number, userId: number) {
  return harness.db.get<{ cursor: number | null }>(
    `SELECT last_read_message_id AS cursor
       FROM conversation_members
      WHERE conversation_id = ? AND user_id = ?`,
    conversationId,
    userId,
  )?.cursor;
}

test("an upgrade without a usable session is refused with 401", async (t) => {
  const harness = await startHarness();
  t.after(() => harness.close());

  assert.equal(await upgradeStatus(harness.url, null), 401);
  assert.equal(
    await upgradeStatus(harness.url, `${SESSION_COOKIE}=not-a-session`),
    401,
  );

  const disabled = seedUser(harness.db, "disabled");
  harness.db.run("UPDATE users SET is_active = 0 WHERE id = ?", disabled.id);
  assert.equal(
    await upgradeStatus(harness.url, `${SESSION_COOKIE}=${disabled.token}`),
    401,
  );
});

test("a valid cookie upgrades and the first frame is hello", async (t) => {
  const harness = await startHarness();
  t.after(() => harness.close());
  const alice = seedUser(harness.db, "alice");

  const client = await openSocket(harness.url, alice.token);
  t.after(() => client.close());

  const hello = await client.waitFor("hello");
  assert.equal(hello.userId, alice.id);
  assert.ok(Number.isInteger(hello.serverTime));
  assert.equal(client.frames[0]?.t, "hello");
});

test("typing is throttled to one broadcast per 3 s and carries a 6 s expiry", async (t) => {
  const harness = await startHarness();
  t.after(() => harness.close());
  const alice = seedUser(harness.db, "alice");
  const bob = seedUser(harness.db, "bob");
  const conversationId = createDm(harness.db, alice, bob);

  const a = await connect(harness, alice);
  const b = await connect(harness, bob);
  t.after(async () => {
    await a.close();
    await b.close();
  });

  a.send({ t: "typing", conversationId });
  const first = await b.waitFor("typing");
  assert.equal(first.userId, alice.id);
  assert.equal(first.conversationId, conversationId);
  assert.ok(first.until - Date.now() > 5_000, "until is roughly now + 6000");

  a.send({ t: "typing", conversationId });
  await sleep(300);
  assert.equal(b.count("typing"), 1, "the repeat inside the window is dropped");

  await sleep(2_900); // more than 3 s since the first broadcast
  a.send({ t: "typing", conversationId });
  const second = await b.waitFor("typing");
  assert.equal(second.userId, alice.id);
  assert.equal(b.count("typing"), 2);
});

test("typing from a non-member, or into a channel, is dropped", async (t) => {
  const harness = await startHarness();
  t.after(() => harness.close());
  const alice = seedUser(harness.db, "alice");
  const bob = seedUser(harness.db, "bob");
  const carol = seedUser(harness.db, "carol");
  const dm = createDm(harness.db, alice, bob);
  const channel = createChannel(harness.db, alice, "general");
  // A real channel membership row: typing is still refused because it is a
  // channel, not because membership is missing.
  harness.db.run(
    "INSERT INTO conversation_members (conversation_id, user_id, joined_at) VALUES (?, ?, ?)",
    channel,
    alice.id,
    Date.now(),
  );

  const a = await connect(harness, alice);
  const b = await connect(harness, bob);
  const c = await connect(harness, carol);
  t.after(async () => {
    await a.close();
    await b.close();
    await c.close();
  });

  c.send({ t: "typing", conversationId: dm });
  a.send({ t: "typing", conversationId: channel });
  await sleep(400);

  assert.equal(a.count("typing"), 0);
  assert.equal(b.count("typing"), 0);
  assert.equal(c.count("typing"), 0);
});

test("recording activity reaches members with a 6 s expiry and is throttled", async (t) => {
  const harness = await startHarness();
  t.after(() => harness.close());
  const alice = seedUser(harness.db, "alice");
  const bob = seedUser(harness.db, "bob");
  const dm = createDm(harness.db, alice, bob);

  const a = await connect(harness, alice);
  const b = await connect(harness, bob);
  t.after(async () => {
    await a.close();
    await b.close();
  });

  a.send({ t: "recording", conversationId: dm, active: true });
  const started = await b.waitFor("activity");
  assert.equal(started.conversationId, dm);
  assert.equal(started.userId, alice.id);
  assert.equal(started.kind, "recording");
  assert.equal(started.active, true);
  assert.ok(Number.isInteger(started.until));
  assert.ok(started.until - Date.now() > 5_000, "active expires about 6 s out");

  a.send({ t: "recording", conversationId: dm, active: true });
  await sleep(300);
  assert.equal(b.count("activity"), 1, "a repeat inside the 3 s window is dropped");
});

test("recording is dropped from a non-member, a channel and notes-to-self", async (t) => {
  const harness = await startHarness();
  t.after(() => harness.close());
  const alice = seedUser(harness.db, "alice");
  const bob = seedUser(harness.db, "bob");
  const carol = seedUser(harness.db, "carol");
  const dm = createDm(harness.db, alice, bob);
  const channel = createChannel(harness.db, alice, "general");
  harness.db.run(
    "INSERT INTO conversation_members (conversation_id, user_id, joined_at) VALUES (?, ?, ?)",
    channel,
    alice.id,
    Date.now(),
  );
  const self = createSelfConversation(harness.db, alice);

  const a = await connect(harness, alice);
  const b = await connect(harness, bob);
  const c = await connect(harness, carol);
  t.after(async () => {
    await a.close();
    await b.close();
    await c.close();
  });

  c.send({ t: "recording", conversationId: dm, active: true });
  a.send({ t: "recording", conversationId: channel, active: true });
  a.send({ t: "recording", conversationId: self, active: true });
  await sleep(400);

  assert.equal(a.count("activity"), 0);
  assert.equal(b.count("activity"), 0);
  assert.equal(c.count("activity"), 0);
});

test("a recording stop clears immediately and resets the throttle", async (t) => {
  const harness = await startHarness();
  t.after(() => harness.close());
  const alice = seedUser(harness.db, "alice");
  const bob = seedUser(harness.db, "bob");
  const dm = createDm(harness.db, alice, bob);

  const a = await connect(harness, alice);
  const b = await connect(harness, bob);
  t.after(async () => {
    await a.close();
    await b.close();
  });

  a.send({ t: "recording", conversationId: dm, active: true });
  await b.waitFor("activity", (frame) => frame.active);

  const sentAt = Date.now();
  a.send({ t: "recording", conversationId: dm, active: false });
  const stopped = await b.waitFor("activity", (frame) => !frame.active);
  assert.equal(stopped.active, false);
  assert.ok(Number.isInteger(stopped.until));
  assert.ok(stopped.until - sentAt < 2_000, "a stop expires now, not 6 s out");

  // The stop reset the window, so the next start broadcasts at once.
  a.send({ t: "recording", conversationId: dm, active: true });
  const restarted = await b.waitFor("activity", (frame) => frame.active);
  assert.equal(restarted.active, true);
  assert.equal(b.count("activity"), 3);
});

test("a read cursor advances and never regresses", async (t) => {
  const harness = await startHarness();
  t.after(() => harness.close());
  const alice = seedUser(harness.db, "alice");
  const bob = seedUser(harness.db, "bob");
  const dm = createDm(harness.db, alice, bob);
  const firstId = addMessage(harness.db, dm, bob.id, "first");
  const secondId = addMessage(harness.db, dm, bob.id, "second");

  const a = await connect(harness, alice);
  const b = await connect(harness, bob);
  t.after(async () => {
    await a.close();
    await b.close();
  });

  a.send({ t: "read", conversationId: dm, messageId: secondId });
  const advanced = await b.waitFor("read.updated");
  assert.equal(advanced.conversationId, dm);
  assert.equal(advanced.userId, alice.id);
  assert.equal(advanced.messageId, secondId);
  assert.equal(readCursor(harness, dm, alice.id), secondId);

  a.send({ t: "read", conversationId: dm, messageId: firstId });
  await sleep(300);
  assert.equal(readCursor(harness, dm, alice.id), secondId, "cursor moved backwards");
  assert.equal(
    b.count("read.updated", (frame) => frame.t === "read.updated" && frame.messageId === firstId),
    0,
  );
});

test("presence follows visibility, then goes offline after the grace window", async (t) => {
  const harness = await startHarness();
  t.after(() => harness.close());
  const alice = seedUser(harness.db, "alice");
  const bob = seedUser(harness.db, "bob");
  createDm(harness.db, alice, bob);

  const a = await connect(harness, alice);
  const b = await connect(harness, bob);
  t.after(async () => {
    await b.close();
  });

  a.send({ t: "presence", state: "away" });
  const away = await b.waitFor(
    "presence.changed",
    (frame) => frame.userId === alice.id && frame.state === "away",
  );
  assert.equal(away.state, "away");

  await a.close();
  const offline = await b.waitFor(
    "presence.changed",
    (frame) => frame.userId === alice.id && frame.state === "offline",
    2_000,
  );
  assert.equal(offline.state, "offline");

  const seen = harness.db.get<{ lastSeenAt: number | null }>(
    "SELECT last_seen_at AS lastSeenAt FROM users WHERE id = ?",
    alice.id,
  );
  assert.ok(seen?.lastSeenAt !== null, "last_seen_at is written on transitions");

  const states = harness.db
    .all<{ state: string }>(
      "SELECT state FROM presence_events WHERE user_id = ? ORDER BY id",
      alice.id,
    )
    .map((row) => row.state);
  assert.deepEqual(states, ["online", "away", "offline"]);
});

test("a connected user with no input for the idle window goes away", async (t) => {
  const harness = await startHarness();
  t.after(() => harness.close());
  const alice = seedUser(harness.db, "alice");
  const bob = seedUser(harness.db, "bob");
  createDm(harness.db, alice, bob);

  const a = await connect(harness, alice);
  const b = await connect(harness, bob);
  t.after(async () => {
    await a.close();
    await b.close();
  });

  // Test timings: 2 s idle, 20 ms evaluation tick. Alice sends nothing.
  const away = await b.waitFor(
    "presence.changed",
    (frame) => frame.userId === alice.id && frame.state === "away",
    3_000,
  );
  assert.equal(away.state, "away");
});

test("GET /api/users/:id reports away for a hidden tab", async (t) => {
  const harness = await startHarness();
  t.after(() => harness.close());
  const alice = seedUser(harness.db, "alice");
  const bob = seedUser(harness.db, "bob");

  const a = await connect(harness, alice);
  t.after(() => a.close());

  // Wait for the transition itself: the frame proves the service has applied
  // the hidden tab before the REST read asks for it (not the idle timer).
  a.send({ t: "presence", state: "away" });
  await a.waitFor(
    "presence.changed",
    (frame) => frame.userId === alice.id && frame.state === "away",
  );

  const response = await harness.app.inject({
    method: "GET",
    url: `/api/users/${alice.id}`,
    headers: { cookie: `${SESSION_COOKIE}=${bob.token}` },
  });
  assert.equal(response.statusCode, 200);
  assert.equal(response.json().user.presence, "away");
});

test("a broadcast reaches members only", async (t) => {
  const harness = await startHarness();
  t.after(() => harness.close());
  const alice = seedUser(harness.db, "alice");
  const bob = seedUser(harness.db, "bob");
  const carol = seedUser(harness.db, "carol");
  const dm = createDm(harness.db, alice, bob);
  const messageId = addMessage(harness.db, dm, bob.id, "hello");

  const a = await connect(harness, alice);
  const b = await connect(harness, bob);
  const c = await connect(harness, carol);
  t.after(async () => {
    await a.close();
    await b.close();
    await c.close();
  });

  a.send({ t: "read", conversationId: dm, messageId });
  await b.waitFor("read.updated");
  await sleep(300);

  assert.equal(b.count("read.updated"), 1);
  assert.equal(c.count("read.updated"), 0, "an outsider received a member-only frame");
});

test("removal drops the socket without claiming the session was revoked", async (t) => {
  const harness = await startHarness();
  t.after(() => harness.close());
  const bob = seedUser(harness.db, "bob");

  const b = await connect(harness, bob);

  // CHAT-SERVER calls this when a member is removed (`D-34`); the session is
  // still valid, so no `session.revoked` frame may be sent.
  harness.hub.dropUser(bob.id);
  const closed = await b.waitForClose();
  assert.equal(closed.code, 4001);
  assert.equal(b.count("session.revoked"), 0);
});

test("revoking a session sends session.revoked then closes with 4001", async (t) => {
  const harness = await startHarness();
  t.after(() => harness.close());
  const alice = seedUser(harness.db, "alice");
  const bob = seedUser(harness.db, "bob");
  createDm(harness.db, alice, bob);

  const a = await connect(harness, alice);

  harness.db.run(
    "UPDATE sessions SET revoked_at = ? WHERE id = ?",
    Date.now(),
    alice.sessionId,
  );
  harness.hub.dropSession(alice.sessionId);

  const revoked = await a.waitFor("session.revoked");
  assert.equal(revoked.sessionId, alice.sessionId);
  const closed = await a.waitForClose();
  assert.equal(closed.code, 4001);
  assert.equal(harness.hub.size, 0);
});
