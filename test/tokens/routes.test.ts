/**
 * Token and governance-settings routes (`docs/07-governance-api.md`):
 * balance/history, public balance, transfers with their error codes, and the
 * admin settings read/patch with an audit row.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { transfer, utcDay } from "../../src/server/tokens/ledger.js";
import { api, makeHarness, seedUser } from "./helpers.js";

test("GET /tokens/me returns today's balance and ledger, newest first", async (t) => {
  const harness = await makeHarness(t);
  const ada = seedUser(harness, { handle: "ada" });
  const now = Date.now();

  const response = await api(harness, ada, "GET", "/api/tokens/me");
  assert.equal(response.statusCode, 200);
  const body = response.json();
  assert.deepEqual(body.balance, {
    userId: ada.id,
    balance: 50,
    day: utcDay(now),
  });
  assert.equal(body.history.length, 1);
  assert.equal(body.history[0].delta, 50);
  assert.equal(body.history[0].reason, "daily_grant");
  assert.equal(body.history[0].refType, "day");
  assert.equal(body.history[0].refId, utcDay(now));
  assert.equal(typeof body.history[0].at, "number");

  const anonymous = await api(harness, null, "GET", "/api/tokens/me");
  assert.equal(anonymous.statusCode, 401);
});

test("GET /tokens/user/:userId is public to users and 404s unknown ids", async (t) => {
  const harness = await makeHarness(t);
  const ada = seedUser(harness, { handle: "ada" });
  const bob = seedUser(harness, { handle: "bob" });

  const view = await api(harness, ada, "GET", `/api/tokens/user/${bob.id}`);
  assert.equal(view.statusCode, 200);
  assert.deepEqual(view.json(), {
    userId: bob.id,
    balance: 50,
    day: utcDay(Date.now()),
  });

  const missing = await api(harness, ada, "GET", "/api/tokens/user/99999");
  assert.equal(missing.statusCode, 404);
  assert.equal(missing.json().error.code, "not_found");

  const anonymous = await api(harness, null, "GET", `/api/tokens/user/${bob.id}`);
  assert.equal(anonymous.statusCode, 401);
});

test("POST /tokens/transfer moves tokens atomically and reports both balances", async (t) => {
  const harness = await makeHarness(t);
  const ada = seedUser(harness, { handle: "ada" });
  const bob = seedUser(harness, { handle: "bob" });

  const response = await api(harness, ada, "POST", "/api/tokens/transfer", {
    toUserId: bob.id,
    amount: 10,
  });
  assert.equal(response.statusCode, 200);
  const body = response.json();
  assert.deepEqual(body.from, {
    userId: ada.id,
    balance: 40,
    day: utcDay(Date.now()),
  });
  assert.deepEqual(body.to, {
    userId: bob.id,
    balance: 60,
    day: utcDay(Date.now()),
  });

  const senderMe = await api(harness, ada, "GET", "/api/tokens/me");
  assert.equal(senderMe.json().balance.balance, 40);
  assert.deepEqual(
    senderMe.json().history.map((entry: { reason: string }) => entry.reason),
    ["transfer_out", "daily_grant"],
  );
  assert.equal(senderMe.json().history[0].delta, -10);
  assert.equal(senderMe.json().history[0].refType, "user");
  assert.equal(senderMe.json().history[0].refId, String(bob.id));

  const recipientMe = await api(harness, bob, "GET", "/api/tokens/me");
  assert.equal(recipientMe.json().balance.balance, 60);
  assert.deepEqual(
    recipientMe.json().history.map((entry: { reason: string }) => entry.reason),
    ["transfer_in", "daily_grant"],
  );
  assert.equal(recipientMe.json().history[0].delta, 10);
  assert.equal(recipientMe.json().history[0].refId, String(ada.id));
});

test("POST /tokens/transfer maps every refusal to its contract code", async (t) => {
  const harness = await makeHarness(t);
  const ada = seedUser(harness, { handle: "ada" });
  const bob = seedUser(harness, { handle: "bob" });
  const bot = seedUser(harness, { handle: "bot", kind: "agent" });

  const cases: Array<{ body: unknown; status: number; code: string }> = [
    { body: { toUserId: ada.id, amount: 5 }, status: 409, code: "transfer_to_self" },
    { body: { toUserId: bob.id, amount: 51 }, status: 409, code: "insufficient_tokens" },
    { body: { toUserId: bot.id, amount: 5 }, status: 409, code: "recipient_not_person" },
    { body: { toUserId: 99999, amount: 5 }, status: 404, code: "not_found" },
    { body: { toUserId: bob.id, amount: 0 }, status: 400, code: "invalid_amount" },
    { body: { toUserId: bob.id, amount: 1.5 }, status: 400, code: "invalid_amount" },
    { body: { toUserId: bob.id, amount: -3 }, status: 400, code: "invalid_amount" },
  ];
  for (const entry of cases) {
    const response = await api(harness, ada, "POST", "/api/tokens/transfer", entry.body);
    assert.equal(response.statusCode, entry.status, JSON.stringify(entry.body));
    assert.equal(response.json().error.code, entry.code, JSON.stringify(entry.body));
  }

  // Refusals spent nothing and created no transfer rows.
  const me = await api(harness, ada, "GET", "/api/tokens/me");
  assert.equal(me.json().balance.balance, 50);
  assert.equal(
    harness.db.get<{ n: number }>(
      `SELECT COUNT(*) AS n FROM token_ledger WHERE reason LIKE 'transfer_%'`,
    )?.n,
    0,
  );

  const anonymous = await api(harness, null, "POST", "/api/tokens/transfer", {
    toUserId: bob.id,
    amount: 5,
  });
  assert.equal(anonymous.statusCode, 401);
});

test("transfer rolls back both ledger rows if the transaction fails", async (t) => {
  const harness = await makeHarness(t);
  const ada = seedUser(harness, { handle: "ada" });
  const bob = seedUser(harness, { handle: "bob" });
  const now = Date.now();

  assert.throws(() =>
    harness.db.transaction(() => {
      // The route's transaction shape: ledger transfer then a later failure.
      transfer(harness.db, { fromUserId: ada.id, toUserId: bob.id, amount: 10, now });
      throw new Error("after transfer");
    }),
  );

  assert.equal(
    harness.db.get<{ n: number }>(
      `SELECT COUNT(*) AS n FROM token_ledger WHERE reason LIKE 'transfer_%'`,
    )?.n,
    0,
  );
  const me = await api(harness, ada, "GET", "/api/tokens/me");
  assert.equal(me.json().balance.balance, 50);
});

test("GET/PATCH /admin/governance/settings are admin-only and audited", async (t) => {
  const harness = await makeHarness(t);
  const admin = seedUser(harness, { handle: "root", isAdmin: true });
  const member = seedUser(harness, { handle: "member" });

  const list = await api(harness, admin, "GET", "/api/admin/governance/settings");
  assert.equal(list.statusCode, 200);
  assert.deepEqual(list.json().settings, {
    daily_grant: 50,
    game_daily_stake_cap: 50,
    poll_create_cost: 5,
    agent_invoke_cost: 5,
    pin_cost: 5,
    unpin_cost: 5,
    pin_swap_cost: 5,
  });

  const memberGet = await api(harness, member, "GET", "/api/admin/governance/settings");
  assert.equal(memberGet.statusCode, 403);
  const memberPatch = await api(harness, member, "PATCH", "/api/admin/governance/settings", {
    key: "pin_cost",
    value: 7,
  });
  assert.equal(memberPatch.statusCode, 403);
  const anonymous = await api(harness, null, "GET", "/api/admin/governance/settings");
  assert.equal(anonymous.statusCode, 401);

  const patched = await api(harness, admin, "PATCH", "/api/admin/governance/settings", {
    key: "pin_cost",
    value: 7,
  });
  assert.equal(patched.statusCode, 200);
  assert.equal(patched.json().settings.pin_cost, 7);
  assert.equal(patched.json().settings.daily_grant, 50);
  assert.equal(
    harness.db.get<{ value: number }>(
      `SELECT value FROM governance_settings WHERE key = 'pin_cost'`,
    )?.value,
    7,
  );

  const audit = harness.db.all<{
    actor_id: number;
    action: string;
    target: string | null;
    detail: string | null;
  }>(`SELECT actor_id, action, target, detail FROM admin_audit ORDER BY id`);
  assert.equal(audit.length, 1);
  assert.equal(audit[0]?.actor_id, admin.id);
  assert.equal(audit[0]?.action, "governance.setting.update");
  assert.equal(audit[0]?.target, "setting:pin_cost");
  assert.deepEqual(JSON.parse(audit[0]?.detail ?? "{}"), {
    key: "pin_cost",
    previous: 5,
    value: 7,
  });

  const unknown = await api(harness, admin, "PATCH", "/api/admin/governance/settings", {
    key: "nope",
    value: 1,
  });
  assert.equal(unknown.statusCode, 400);
  assert.equal(unknown.json().error.code, "unknown_setting");

  for (const value of [-1, 1.5]) {
    const bad = await api(harness, admin, "PATCH", "/api/admin/governance/settings", {
      key: "pin_cost",
      value,
    });
    assert.equal(bad.statusCode, 400);
    assert.equal(bad.json().error.code, "invalid_value");
  }

  // Failed patches leave the setting and audit log untouched.
  assert.equal(
    harness.db.get<{ value: number }>(
      `SELECT value FROM governance_settings WHERE key = 'pin_cost'`,
    )?.value,
    7,
  );
  assert.equal(
    harness.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM admin_audit`)?.n,
    1,
  );
});
