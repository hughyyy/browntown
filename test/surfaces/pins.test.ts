/**
 * Pins: cost, swap single charge, limit, unpin, permissions and cascade on
 * message deletion (`FR-57`, `D-61`, `NFR-17`).
 */
import assert from "node:assert/strict";
import test from "node:test";
import type { Db } from "../../src/server/db.js";
import { api, createGroup, seedUser, type ErrorShape } from "../chat/helpers.js";
import { makeSurfaceHarness, sendMessage } from "./helpers.js";

interface PinShape {
  messageId: number;
  pinnedBy: number;
  createdAt: number;
  preview: string;
}

function ledger(db: Db, userId: number) {
  return db
    .all<{ delta: number; reason: string }>(
      `SELECT delta, reason FROM token_ledger WHERE user_id = ? ORDER BY id`,
      userId,
    )
    .map((row) => `${row.reason}:${row.delta}`);
}

test("pins charge pin_cost, hide from non-members and unpin charges unpin_cost", async (t) => {
  const h = await makeSurfaceHarness();
  t.after(() => h.close());
  const owner = seedUser(h, { handle: "owner" });
  const member = seedUser(h, { handle: "member" });
  const outsider = seedUser(h, { handle: "outsider" });
  const groupId = await createGroup(h, owner, "Crew", [member.id]);
  const messageId = await sendMessage(h, owner, groupId, "hello pins");

  const hidden = await api(h, outsider, "GET", `/api/conversations/${groupId}/pins`);
  assert.equal(hidden.statusCode, 404);

  const pin = await api(h, member, "POST", `/api/messages/${messageId}/pin`, {});
  assert.equal(pin.statusCode, 200, pin.body);
  const pins = pin.json<{ pins: PinShape[] }>().pins;
  assert.equal(pins.length, 1);
  assert.equal(pins[0]?.messageId, messageId);
  assert.equal(pins[0]?.pinnedBy, member.id);
  assert.equal(pins[0]?.preview, "hello pins");
  assert.deepEqual(ledger(h.db, member.id), ["daily_grant:50", "pin:-5"]);

  // A repeat pin is idempotent and never double-charges.
  const retry = await api(h, member, "POST", `/api/messages/${messageId}/pin`, {});
  assert.equal(retry.statusCode, 200);
  assert.deepEqual(ledger(h.db, member.id), ["daily_grant:50", "pin:-5"]);

  // Pinned preview follows edits.
  const edited = await api(h, owner, "PATCH", `/api/messages/${messageId}`, {
    body: "edited body",
  });
  assert.equal(edited.statusCode, 200);
  const listed = await api(h, member, "GET", `/api/conversations/${groupId}/pins`);
  assert.equal(listed.json<{ pins: PinShape[] }>().pins[0]?.preview, "edited body");

  const unpin = await api(h, member, "DELETE", `/api/messages/${messageId}/pin`);
  assert.equal(unpin.statusCode, 200);
  assert.deepEqual(unpin.json<{ ok: boolean }>(), { ok: true });
  assert.deepEqual(ledger(h.db, member.id), ["daily_grant:50", "pin:-5", "unpin:-5"]);

  const empty = await api(h, member, "GET", `/api/conversations/${groupId}/pins`);
  assert.deepEqual(empty.json<{ pins: PinShape[] }>().pins, []);

  const again = await api(h, member, "DELETE", `/api/messages/${messageId}/pin`);
  assert.equal(again.statusCode, 404);
  assert.equal(again.json<ErrorShape>().error.code, "not_pinned");
});

test("swap unpins the old message and charges pin_swap_cost once", async (t) => {
  const h = await makeSurfaceHarness();
  t.after(() => h.close());
  const owner = seedUser(h, { handle: "owner" });
  const member = seedUser(h, { handle: "member" });
  const groupId = await createGroup(h, owner, "Swap", [member.id]);
  const first = await sendMessage(h, owner, groupId, "first");
  const second = await sendMessage(h, owner, groupId, "second");

  const pinFirst = await api(h, member, "POST", `/api/messages/${first}/pin`, {});
  assert.equal(pinFirst.statusCode, 200);

  const missingOld = await api(h, member, "POST", `/api/messages/${second}/pin`, {
    replaceMessageId: 99999,
  });
  assert.equal(missingOld.statusCode, 404);
  assert.equal(missingOld.json<ErrorShape>().error.code, "not_pinned");

  const swapped = await api(h, member, "POST", `/api/messages/${second}/pin`, {
    replaceMessageId: first,
  });
  assert.equal(swapped.statusCode, 200, swapped.body);
  const pins = swapped.json<{ pins: PinShape[] }>().pins;
  assert.deepEqual(
    pins.map((item) => item.messageId),
    [second],
  );
  assert.deepEqual(ledger(h.db, member.id), [
    "daily_grant:50",
    "pin:-5",
    "pin_swap:-5",
  ]);
});

test("pin limit is five per conversation and swaps still work at the cap", async (t) => {
  const h = await makeSurfaceHarness();
  t.after(() => h.close());
  const owner = seedUser(h, { handle: "owner" });
  const member = seedUser(h, { handle: "member" });
  const groupId = await createGroup(h, owner, "Cap", [member.id]);
  const ids: number[] = [];
  for (let i = 1; i <= 6; i += 1) {
    ids.push(await sendMessage(h, owner, groupId, `message ${i}`));
  }

  for (const id of ids.slice(0, 5)) {
    const response = await api(h, member, "POST", `/api/messages/${id}/pin`, {});
    assert.equal(response.statusCode, 200, response.body);
  }
  const sixth = ids[5] as number;
  const capped = await api(h, member, "POST", `/api/messages/${sixth}/pin`, {});
  assert.equal(capped.statusCode, 409);
  assert.equal(capped.json<ErrorShape>().error.code, "pin_limit");
  assert.deepEqual(ledger(h.db, member.id), [
    "daily_grant:50",
    "pin:-5",
    "pin:-5",
    "pin:-5",
    "pin:-5",
    "pin:-5",
  ]);

  const swapped = await api(h, member, "POST", `/api/messages/${sixth}/pin`, {
    replaceMessageId: ids[0],
  });
  assert.equal(swapped.statusCode, 200, swapped.body);
  const pins = swapped.json<{ pins: PinShape[] }>().pins;
  assert.equal(pins.length, 5);
  assert.equal(pins.some((pin) => pin.messageId === ids[0]), false);
  assert.equal(pins.some((pin) => pin.messageId === sixth), true);
});

test("deleting a message removes its pin, frees a slot and cascades", async (t) => {
  const h = await makeSurfaceHarness();
  t.after(() => h.close());
  const owner = seedUser(h, { handle: "owner" });
  const member = seedUser(h, { handle: "member" });
  const groupId = await createGroup(h, owner, "Delete", [member.id]);
  const deleted = await sendMessage(h, owner, groupId, "doomed");
  const others: number[] = [];
  for (let i = 0; i < 5; i += 1) {
    others.push(await sendMessage(h, owner, groupId, `other ${i}`));
  }

  const pinned = await api(h, member, "POST", `/api/messages/${deleted}/pin`, {});
  assert.equal(pinned.statusCode, 200);

  const removed = await api(h, owner, "DELETE", `/api/messages/${deleted}`);
  assert.equal(removed.statusCode, 200);

  const pinRows = h.db.get<{ count: number }>(
    `SELECT COUNT(*) AS count FROM pins WHERE message_id = ?`,
    deleted,
  );
  assert.equal(pinRows?.count, 0, "soft delete removes the pin row");

  const listed = await api(h, member, "GET", `/api/conversations/${groupId}/pins`);
  assert.deepEqual(listed.json<{ pins: PinShape[] }>().pins, []);

  // All five slots are free again.
  for (const id of others) {
    const response = await api(h, member, "POST", `/api/messages/${id}/pin`, {});
    assert.equal(response.statusCode, 200, response.body);
  }

  // A hard delete (conversation teardown) cascades through the FK too.
  const member2 = seedUser(h, { handle: "member2" });
  const group2 = await createGroup(h, owner, "Cascade", [member2.id]);
  const message2 = await sendMessage(h, owner, group2, "hard delete me");
  await api(h, member2, "POST", `/api/messages/${message2}/pin`, {});
  h.db.run(`DELETE FROM messages WHERE id = ?`, message2);
  const after = h.db.get<{ count: number }>(
    `SELECT COUNT(*) AS count FROM pins WHERE message_id = ?`,
    message2,
  );
  assert.equal(after?.count, 0);
});

test("insufficient tokens leaves the pin unpinned and uncharged", async (t) => {
  const h = await makeSurfaceHarness();
  t.after(() => h.close());
  const owner = seedUser(h, { handle: "owner" });
  const member = seedUser(h, { handle: "member" });
  const groupId = await createGroup(h, owner, "Broke", [member.id]);
  const messageId = await sendMessage(h, owner, groupId, "costly");

  // Zero out the member's daily balance (grant + spend the same 50).
  h.db.run(
    `INSERT INTO token_ledger (user_id, delta, reason, ref_type, ref_id, at)
     VALUES (?, -50, 'admin_adjust', NULL, NULL, ?)`,
    member.id,
    Date.now(),
  );
  const denied = await api(h, member, "POST", `/api/messages/${messageId}/pin`, {});
  assert.equal(denied.statusCode, 409);
  assert.equal(denied.json<ErrorShape>().error.code, "insufficient_tokens");

  const pins = await api(h, member, "GET", `/api/conversations/${groupId}/pins`);
  assert.deepEqual(pins.json<{ pins: PinShape[] }>().pins, []);
});
