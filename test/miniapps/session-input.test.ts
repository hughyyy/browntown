import assert from "node:assert/strict";
import test from "node:test";
import {
  api,
  createGameApp,
  createGroup,
  makeHarness,
  seedUser,
} from "./helpers.js";

test("session input validates, round-trips and is exposed on every session view", async (t) => {
  const harness = await makeHarness();
  t.after(() => harness.close());
  const admin = seedUser(harness, { handle: "admin", isAdmin: true });
  const alice = seedUser(harness, { handle: "alice" });
  const bob = seedUser(harness, { handle: "bob" });
  const app = await createGameApp(harness, admin, {
    id: "editor-app",
    permissions: ["members", "attach", "state"],
    maxStake: 0,
    maxPayout: 0,
  });
  const groupId = await createGroup(harness, alice, "Editors", [bob.id]);

  const input = { attachmentId: 42, nested: { a: [1, 2], note: "fry" } };
  const opened = await api(harness, alice, "POST", `/api/miniapps/${app.id}/sessions`, {
    conversationId: groupId,
    input,
  });
  assert.equal(opened.statusCode, 201, opened.body);
  const session = opened.json<{
    session: { id: number; input: Record<string, unknown> | null; status: string };
  }>().session;
  assert.equal(session.status, "open");
  assert.deepEqual(session.input, input);

  const stored = harness.db.get<{ input_json: string | null }>(
    `SELECT input_json FROM game_sessions WHERE id = ?`,
    session.id,
  );
  assert.equal(stored?.input_json, JSON.stringify(input));

  const detail = await api(harness, bob, "GET", `/api/miniapps/sessions/${session.id}`);
  assert.equal(detail.statusCode, 200, detail.body);
  assert.deepEqual(
    detail.json<{ session: { input: unknown } }>().session.input,
    input,
  );
  const list = await api(harness, alice, "GET", `/api/miniapps/sessions?conversationId=${groupId}`);
  assert.deepEqual(
    list.json<{ sessions: { id: number; input: unknown }[] }>().sessions[0]?.input,
    input,
  );

  const without = await api(harness, alice, "POST", `/api/miniapps/${app.id}/sessions`, {
    conversationId: groupId,
  });
  assert.equal(without.statusCode, 201, without.body);
  const bare = without.json<{ session: { id: number; input: unknown } }>().session;
  assert.equal(bare.input, null);
  assert.equal(
    harness.db.get<{ input_json: string | null }>(
      `SELECT input_json FROM game_sessions WHERE id = ?`,
      bare.id,
    )?.input_json,
    null,
  );

  for (const bad of [[], "text", 7, null, true]) {
    const response = await api(harness, alice, "POST", `/api/miniapps/${app.id}/sessions`, {
      conversationId: groupId,
      input: bad,
    });
    assert.equal(response.statusCode, 400, `${JSON.stringify(bad)}: ${response.body}`);
    assert.equal(response.json<{ error: { code: string } }>().error.code, "invalid_input");
  }

  const justUnder = await api(harness, alice, "POST", `/api/miniapps/${app.id}/sessions`, {
    conversationId: groupId,
    input: { text: "a".repeat(1000) },
  });
  assert.equal(justUnder.statusCode, 201, justUnder.body);

  const justOver = await api(harness, alice, "POST", `/api/miniapps/${app.id}/sessions`, {
    conversationId: groupId,
    input: { text: "a".repeat(1020) },
  });
  assert.equal(justOver.statusCode, 400, justOver.body);
  assert.equal(justOver.json<{ error: { code: string } }>().error.code, "input_too_large");

  // The cap is UTF-8 bytes, not code points.
  const multibyte = await api(harness, alice, "POST", `/api/miniapps/${app.id}/sessions`, {
    conversationId: groupId,
    input: { text: "é".repeat(512) },
  });
  assert.equal(multibyte.statusCode, 400, multibyte.body);
  assert.equal(multibyte.json<{ error: { code: string } }>().error.code, "input_too_large");
});

test("complete ends a zero-stake attach session as settled without ledger movement", async (t) => {
  const harness = await makeHarness();
  t.after(() => harness.close());
  const admin = seedUser(harness, { handle: "admin", isAdmin: true });
  const alice = seedUser(harness, { handle: "alice" });
  const bob = seedUser(harness, { handle: "bob" });
  const app = await createGameApp(harness, admin, {
    id: "fry-app",
    permissions: ["members", "state", "attach"],
    maxStake: 0,
    maxPayout: 0,
  });
  const groupId = await createGroup(harness, alice, "Fry", [bob.id]);

  const opened = await api(harness, alice, "POST", `/api/miniapps/${app.id}/sessions`, {
    conversationId: groupId,
    input: { attachmentId: 11 },
  });
  const sessionId = opened.json<{ session: { id: number } }>().session.id;

  const notOwner = await api(harness, bob, "POST", `/api/miniapps/sessions/${sessionId}/complete`);
  assert.equal(notOwner.statusCode, 403, notOwner.body);
  assert.equal(notOwner.json<{ error: { code: string } }>().error.code, "not_owner");

  const completed = await api(
    harness,
    alice,
    "POST",
    `/api/miniapps/sessions/${sessionId}/complete`,
  );
  assert.equal(completed.statusCode, 200, completed.body);
  const session = completed.json<{
    session: {
      status: string;
      payouts: unknown;
      input: unknown;
      settledAt: number | null;
    };
  }>().session;
  assert.equal(session.status, "settled");
  assert.deepEqual(session.payouts, []);
  assert.deepEqual(session.input, { attachmentId: 11 });
  assert.notEqual(session.settledAt, null);

  const ledger = harness.db.get<{ n: number }>(
    `SELECT COUNT(*) AS n FROM token_ledger WHERE ref_type = 'game_session' AND ref_id = ?`,
    String(sessionId),
  );
  assert.equal(ledger?.n, 0, "completing never moves tokens");

  const again = await api(
    harness,
    alice,
    "POST",
    `/api/miniapps/sessions/${sessionId}/complete`,
  );
  assert.equal(again.statusCode, 409, again.body);
  assert.equal(again.json<{ error: { code: string } }>().error.code, "already_settled");

  // A manifest without attach cannot use the shortcut.
  const noAttach = await createGameApp(harness, admin, {
    id: "no-attach",
    permissions: ["members", "state"],
  });
  const plainOpen = await api(harness, alice, "POST", `/api/miniapps/${noAttach.id}/sessions`, {
    conversationId: groupId,
  });
  const plainId = plainOpen.json<{ session: { id: number } }>().session.id;
  const forbidden = await api(
    harness,
    alice,
    "POST",
    `/api/miniapps/sessions/${plainId}/complete`,
  );
  assert.equal(forbidden.statusCode, 403, forbidden.body);
  assert.equal(forbidden.json<{ error: { code: string } }>().error.code, "forbidden");

  // Sessions with stakes must settle or cancel normally, never complete.
  const stakedApp = await createGameApp(harness, admin, {
    id: "attach-stake",
    permissions: ["members", "attach", "stake", "state"],
    maxStake: 10,
  });
  const stakedOpen = await api(harness, alice, "POST", `/api/miniapps/${stakedApp.id}/sessions`, {
    conversationId: groupId,
  });
  const stakedId = stakedOpen.json<{ session: { id: number } }>().session.id;
  const staked = await api(
    harness,
    alice,
    "POST",
    `/api/miniapps/sessions/${stakedId}/stake`,
    { amount: 5 },
  );
  assert.equal(staked.statusCode, 200, staked.body);
  const refused = await api(
    harness,
    alice,
    "POST",
    `/api/miniapps/sessions/${stakedId}/complete`,
  );
  assert.equal(refused.statusCode, 409, refused.body);
  assert.equal(refused.json<{ error: { code: string } }>().error.code, "session_has_stakes");
});
