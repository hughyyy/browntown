import assert from "node:assert/strict";
import test from "node:test";
import { appendAction } from "../../src/server/miniapps/service.js";
import {
  api,
  connect,
  createGameApp,
  createGroup,
  installApp,
  makeHarness,
  seedUser,
  type MiniHarness,
  type SeededUser,
} from "./helpers.js";

async function setup(overrides: Parameters<typeof createGameApp>[2] = {}) {
  const harness = await makeHarness();
  const admin = seedUser(harness, { handle: "admin", isAdmin: true });
  const alice = seedUser(harness, { handle: "alice" });
  const bob = seedUser(harness, { handle: "bob" });
  const carol = seedUser(harness, { handle: "carol" });
  const dave = seedUser(harness, { handle: "dave" });
  const app = await createGameApp(harness, admin, overrides);
  const groupId = await createGroup(harness, alice, "Game night", [bob.id, carol.id]);
  const open = async (user: SeededUser = alice) =>
    api(harness, user, "POST", `/api/miniapps/${app.id}/sessions`, { conversationId: groupId });
  const opened = await open();
  assert.equal(opened.statusCode, 201, opened.body);
  const sessionId = opened.json<{ session: { id: number } }>().session.id;
  return { harness, admin, alice, bob, carol, dave, app, groupId, sessionId, open };
}

test("open, list, get, join and membership rules enforce limits", async (t) => {
  const ctx = await setup();
  const { harness, app, groupId, sessionId, alice, bob, carol, dave, open } = ctx;
  t.after(() => harness.close());

  const opened = await api(harness, alice, "GET", `/api/miniapps/sessions/${sessionId}`);
  assert.equal(opened.statusCode, 200, opened.body);
  const session = opened.json<{ session: { status: string; ownerId: number; players: { userId: number; staked: number }[]; pot: number; stateVersion: number } }>().session;
  assert.equal(session.status, "open");
  assert.equal(session.ownerId, alice.id);
  assert.deepEqual(session.players, [{ userId: alice.id, staked: 0 }]);
  assert.equal(session.pot, 0);

  // A member who has not joined is a spectator; an outsider sees 404.
  assert.equal(
    (await api(harness, bob, "GET", `/api/miniapps/sessions/${sessionId}`)).statusCode,
    200,
  );
  assert.equal(
    (await api(harness, dave, "GET", `/api/miniapps/sessions/${sessionId}`)).statusCode,
    404,
  );
  const nonMemberOpen = await api(harness, dave, "POST", `/api/miniapps/${app.id}/sessions`, {
    conversationId: groupId,
  });
  assert.equal(nonMemberOpen.statusCode, 404);

  // List shows the open session for members and 404s outsiders.
  const listed = await api(harness, bob, "GET", `/api/miniapps/sessions?conversationId=${groupId}`);
  assert.equal(listed.statusCode, 200);
  assert.equal(listed.json<{ sessions: { id: number }[] }>().sessions[0]?.id, sessionId);
  assert.equal(
    (await api(harness, dave, "GET", `/api/miniapps/sessions?conversationId=${groupId}`)).statusCode,
    404,
  );

  // Join while open, idempotently.
  const joined = await api(harness, bob, "POST", `/api/miniapps/sessions/${sessionId}/join`);
  assert.equal(joined.statusCode, 200, joined.body);
  assert.equal(joined.json<{ session: { players: unknown[] } }>().session.players.length, 2);
  const again = await api(harness, bob, "POST", `/api/miniapps/sessions/${sessionId}/join`);
  assert.equal(again.statusCode, 200);
  assert.equal(again.json<{ session: { players: unknown[] } }>().session.players.length, 2);

  // Full session refuses another player.
  const twoPlayer = await createGameApp(harness, ctx.admin, {
    id: "two-player",
    players: { min: 2, max: 2 },
  });
  const fullOpen = await api(harness, alice, "POST", `/api/miniapps/${twoPlayer.id}/sessions`, {
    conversationId: groupId,
  });
  const fullId = fullOpen.json<{ session: { id: number } }>().session.id;
  assert.equal(
    (await api(harness, bob, "POST", `/api/miniapps/sessions/${fullId}/join`)).statusCode,
    200,
  );
  const full = await api(harness, carol, "POST", `/api/miniapps/sessions/${fullId}/join`);
  assert.equal(full.statusCode, 409, full.body);
  assert.equal(full.json<{ error: { code: string } }>().error.code, "session_full");

  // Closed session refuses joins.
  await api(harness, alice, "POST", `/api/miniapps/sessions/${sessionId}/cancel`);
  const closed = await api(harness, carol, "POST", `/api/miniapps/sessions/${sessionId}/join`);
  assert.equal(closed.statusCode, 409, closed.body);
  assert.equal(closed.json<{ error: { code: string } }>().error.code, "session_closed");

  // Five open sessions per app per conversation, then refused.
  for (let i = 0; i < 5; i += 1) {
    const response = await open();
    assert.equal(response.statusCode, 201, response.body);
  }
  const sixth = await open();
  assert.equal(sixth.statusCode, 409, sixth.body);
  assert.equal(sixth.json<{ error: { code: string } }>().error.code, "session_limit");
});

test("disabled apps refuse sessions and are hidden from the launcher", async (t) => {
  const harness = await makeHarness();
  t.after(() => harness.close());
  const admin = seedUser(harness, { handle: "admin", isAdmin: true });
  const alice = seedUser(harness, { handle: "alice" });
  const app = await installApp(harness, admin, { id: "disabled-app" });
  const groupId = await createGroup(harness, alice, "Group");

  const launch = await api(harness, alice, "POST", `/api/miniapps/${app.id}/sessions`, {
    conversationId: groupId,
  });
  assert.equal(launch.statusCode, 403, launch.body);
  assert.equal(launch.json<{ error: { code: string } }>().error.code, "app_disabled");

  const list = await api(harness, alice, "GET", `/api/miniapps?conversationId=${groupId}`);
  assert.equal(list.statusCode, 200);
  assert.equal(list.json<{ apps: unknown[] }>().apps.length, 0);

  const unknown = await api(harness, alice, "POST", "/api/miniapps/nope/sessions", {
    conversationId: groupId,
  });
  assert.equal(unknown.statusCode, 404);
});

test("hub broadcast carries session id, stateVersion and actionSeq on mutations", async (t) => {
  const ctx = await setup();
  const { harness, sessionId, alice, bob } = ctx;
  t.after(() => harness.close());
  const socket = connect(harness, bob);
  assert.equal(
    (await api(harness, bob, "POST", `/api/miniapps/sessions/${sessionId}/join`)).statusCode,
    200,
  );
  const joined = socket.frames.filter((frame) => frame.t === "miniapp.session.updated");
  assert.equal(joined.length, 1);
  const last = joined[0];
  assert.equal(last?.t, "miniapp.session.updated");
  if (last?.t === "miniapp.session.updated") {
    assert.equal(last.sessionId, sessionId);
    assert.equal(last.stateVersion, 0);
    assert.equal(last.actionSeq, 0);
  }
  assert.equal(
    (await api(harness, alice, "POST", `/api/miniapps/sessions/${sessionId}/state`, { blob: { a: 1 } })).statusCode,
    200,
  );
  assert.equal(
    (await api(harness, bob, "POST", `/api/miniapps/sessions/${sessionId}/actions`, { type: "x" })).statusCode,
    201,
  );
  const frames = socket.frames.filter((frame) => frame.t === "miniapp.session.updated");
  const tail = frames[frames.length - 1];
  if (tail?.t === "miniapp.session.updated") {
    assert.equal(tail.stateVersion, 1);
    assert.equal(tail.actionSeq, 1);
  } else {
    assert.fail("expected a miniapp.session.updated frame");
  }
});

test("state and private state enforce size caps, permissions and isolation", async (t) => {
  const ctx = await setup();
  const { harness, sessionId, alice, bob, carol, groupId } = ctx;
  t.after(() => harness.close());

  const state1 = await api(harness, alice, "POST", `/api/miniapps/sessions/${sessionId}/state`, {
    blob: { turn: 1 },
  });
  assert.equal(state1.statusCode, 200, state1.body);
  assert.deepEqual(state1.json(), { version: 1 });

  const unstaked = await api(harness, bob, "POST", `/api/miniapps/sessions/${sessionId}/state`, {
    blob: { turn: 2 },
  });
  assert.equal(unstaked.statusCode, 403, unstaked.body);

  const spectator = await api(harness, carol, "POST", `/api/miniapps/sessions/${sessionId}/state`, {
    blob: { turn: 2 },
  });
  assert.equal(spectator.statusCode, 403, spectator.body);

  await api(harness, bob, "POST", `/api/miniapps/sessions/${sessionId}/join`);
  await api(harness, bob, "POST", `/api/miniapps/sessions/${sessionId}/stake`, { amount: 1 });
  const state2 = await api(harness, bob, "POST", `/api/miniapps/sessions/${sessionId}/state`, {
    blob: { turn: 2 },
  });
  assert.equal(state2.statusCode, 200, state2.body);
  assert.deepEqual(state2.json(), { version: 2 });

  const tooBig = await api(harness, alice, "POST", `/api/miniapps/sessions/${sessionId}/state`, {
    blob: { data: "x".repeat(4096) },
  });
  assert.equal(tooBig.statusCode, 400, tooBig.body);

  // Private blobs are joined-player only and never visible to another viewer.
  const privateBob = await api(harness, bob, "POST", `/api/miniapps/sessions/${sessionId}/state/private`, {
    blob: { dice: [1, 2, 3] },
  });
  assert.equal(privateBob.statusCode, 200, privateBob.body);
  const privateAlice = await api(harness, alice, "POST", `/api/miniapps/sessions/${sessionId}/state/private`, {
    blob: { secret: "alice" },
  });
  assert.equal(privateAlice.statusCode, 200, privateAlice.body);
  const bobView = await api(harness, bob, "GET", `/api/miniapps/sessions/${sessionId}`);
  assert.deepEqual(bobView.json<{ session: { privateBlob: unknown } }>().session.privateBlob, {
    dice: [1, 2, 3],
  });
  const aliceView = await api(harness, alice, "GET", `/api/miniapps/sessions/${sessionId}`);
  assert.deepEqual(aliceView.json<{ session: { privateBlob: unknown } }>().session.privateBlob, {
    secret: "alice",
  });
  const carolView = await api(harness, carol, "GET", `/api/miniapps/sessions/${sessionId}`);
  assert.equal(carolView.json<{ session: { privateBlob: unknown } }>().session.privateBlob, null);
  const carolPrivate = await api(harness, carol, "POST", `/api/miniapps/sessions/${sessionId}/state/private`, {
    blob: { x: 1 },
  });
  assert.equal(carolPrivate.statusCode, 403, carolPrivate.body);
  assert.equal(carolPrivate.json<{ error: { code: string } }>().error.code, "not_in_session");
  const privateTooBig = await api(harness, bob, "POST", `/api/miniapps/sessions/${sessionId}/state/private`, {
    blob: { data: "x".repeat(2048) },
  });
  assert.equal(privateTooBig.statusCode, 400, privateTooBig.body);

  // The shared state blob is visible to members.
  const aliceRead = await api(harness, alice, "GET", `/api/miniapps/sessions/${sessionId}`);
  assert.deepEqual(aliceRead.json<{ session: { stateBlob: unknown; stateVersion: number } }>().session.stateBlob, {
    turn: 2,
  });
  assert.equal(
    aliceRead.json<{ session: { stateVersion: number } }>().session.stateVersion,
    2,
  );

  // State permission is required by both state endpoints.
  const noState = await createGameApp(harness, ctx.admin, {
    id: "no-state",
    permissions: ["members", "stake", "settle"],
  });
  const openNoState = await api(harness, alice, "POST", `/api/miniapps/${noState.id}/sessions`, {
    conversationId: groupId,
  });
  const noStateId = openNoState.json<{ session: { id: number } }>().session.id;
  const denied = await api(harness, alice, "POST", `/api/miniapps/sessions/${noStateId}/state`, {
    blob: { a: 1 },
  });
  assert.equal(denied.statusCode, 403, denied.body);
  assert.equal(denied.json<{ error: { code: string } }>().error.code, "forbidden");
  const deniedPrivate = await api(harness, alice, "POST", `/api/miniapps/sessions/${noStateId}/state/private`, {
    blob: { a: 1 },
  });
  assert.equal(deniedPrivate.statusCode, 403, deniedPrivate.body);
});

test("actions append ordered seq, validate payload, and rate-limit 10 per 5 s", async (t) => {
  const ctx = await setup();
  const { harness, sessionId, alice, bob, carol } = ctx;
  t.after(() => harness.close());

  assert.equal(
    (await api(harness, bob, "POST", `/api/miniapps/sessions/${sessionId}/join`)).statusCode,
    200,
  );
  const first = await api(harness, bob, "POST", `/api/miniapps/sessions/${sessionId}/actions`, {
    type: "bet",
    payload: { amount: 5 },
  });
  assert.equal(first.statusCode, 201, first.body);
  assert.deepEqual(first.json(), { seq: 1 });
  const second = await api(harness, bob, "POST", `/api/miniapps/sessions/${sessionId}/actions`, {
    type: "pass",
  });
  assert.equal(second.statusCode, 201, second.body);
  assert.deepEqual(second.json(), { seq: 2 });

  const view = await api(harness, alice, "GET", `/api/miniapps/sessions/${sessionId}`);
  const actions = view.json<{ session: { actions: { seq: number; userId: number; type: string; payload: unknown }[] } }>().session.actions;
  assert.deepEqual(actions.map((action) => action.seq), [1, 2]);
  assert.equal(actions[0]?.type, "bet");
  assert.deepEqual(actions[0]?.payload, { amount: 5 });
  assert.equal(actions[1]?.payload, null);
  assert.equal(
    harness.db.get<{ action_seq: number }>(`SELECT action_seq FROM game_sessions WHERE id = ?`, sessionId)?.action_seq,
    2,
  );

  const nonPlayer = await api(harness, carol, "POST", `/api/miniapps/sessions/${sessionId}/actions`, {
    type: "x",
  });
  assert.equal(nonPlayer.statusCode, 403, nonPlayer.body);
  assert.equal(nonPlayer.json<{ error: { code: string } }>().error.code, "not_in_session");

  const badType = await api(harness, bob, "POST", `/api/miniapps/sessions/${sessionId}/actions`, {
    type: "x".repeat(33),
  });
  assert.equal(badType.statusCode, 400, badType.body);
  const badPayload = await api(harness, bob, "POST", `/api/miniapps/sessions/${sessionId}/actions`, {
    type: "big",
    payload: { data: "x".repeat(2048) },
  });
  assert.equal(badPayload.statusCode, 400, badPayload.body);

  // Two actions already exist; eight more fill the 10/5 s bucket.
  for (let i = 0; i < 8; i += 1) {
    const response = await api(harness, bob, "POST", `/api/miniapps/sessions/${sessionId}/actions`, {
      type: "tick",
      payload: { i },
    });
    assert.equal(response.statusCode, 201, response.body);
    assert.deepEqual(response.json(), { seq: 3 + i });
  }
  const limited = await api(harness, bob, "POST", `/api/miniapps/sessions/${sessionId}/actions`, {
    type: "too-many",
  });
  assert.equal(limited.statusCode, 429, limited.body);
  assert.equal(limited.json<{ error: { code: string } }>().error.code, "rate_limited");

  // Another player is unaffected by bob's bucket.
  assert.equal(
    (await api(harness, alice, "POST", `/api/miniapps/sessions/${sessionId}/actions`, { type: "ok" })).statusCode,
    201,
  );

  // The bucket expires after 5 s (injected clock).
  const later = appendAction(
    harness.app.db,
    harness.hub,
    bob.id,
    sessionId,
    "later",
    null,
    { now: Date.now() + 6000 },
  );
  assert.equal(later.seq, 12);

  // A closed session refuses actions.
  await api(harness, alice, "POST", `/api/miniapps/sessions/${sessionId}/cancel`);
  const closed = await api(harness, bob, "POST", `/api/miniapps/sessions/${sessionId}/actions`, {
    type: "late",
  });
  assert.equal(closed.statusCode, 409, closed.body);
  assert.equal(closed.json<{ error: { code: string } }>().error.code, "session_closed");
});

test("open session rejects a conversation that does not exist", async (t) => {
  const harness: MiniHarness = await makeHarness();
  t.after(() => harness.close());
  const admin = seedUser(harness, { handle: "admin", isAdmin: true });
  const alice = seedUser(harness, { handle: "alice" });
  const app = await createGameApp(harness, admin, { id: "missing-conv" });
  const response = await api(harness, alice, "POST", `/api/miniapps/${app.id}/sessions`, {
    conversationId: 99999,
  });
  assert.equal(response.statusCode, 404);
});
