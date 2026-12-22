/**
 * Expiry: the sweep closes polls whose `closes_at` passed, once, emits frames
 * and events, and refuses later votes (FR-53, D-57).
 */
import assert from "node:assert/strict";
import test from "node:test";
import { closeExpired, createPoll, getPoll } from "../../src/server/polls/service.js";
import {
  api,
  connect,
  createGroup,
  makeHarness,
  seedUser,
  type PollShape,
} from "./helpers.js";

test("closeExpired closes due polls once, broadcasts, and rejects later votes", async (t) => {
  const harness = await makeHarness();
  t.after(() => harness.close());
  const owner = seedUser(harness, { handle: "owner" });
  const member = seedUser(harness, { handle: "member" });
  const groupId = await createGroup(harness, owner, "Room", [member.id]);
  const socket = connect(harness, owner);

  const created = await api(harness, owner, "POST", `/api/conversations/${groupId}/polls`, {
    kind: "yes_no",
    choice: "single",
    question: "Expires?",
  });
  assert.equal(created.statusCode, 201);
  const poll = created.json<{ poll: PollShape }>().poll;
  const optionId = poll.options[0].id;

  const now = Date.now();
  // Move the deadline just past without waiting for the real 24h duration.
  harness.db.run(`UPDATE polls SET closes_at = ? WHERE id = ?`, now - 1000, poll.id);

  // Before the sweep, an expired poll is already closed to voters.
  const earlyVote = await api(harness, member, "POST", `/api/polls/${poll.id}/votes`, {
    optionIds: [optionId],
  });
  assert.equal(earlyVote.statusCode, 409);
  assert.equal(earlyVote.json<{ error: { code: string } }>().error.code, "poll_closed");

  assert.equal(closeExpired(harness.db, harness.hub, now), 1);
  assert.equal(closeExpired(harness.db, harness.hub, now), 0);

  const view = getPoll(harness.db, owner.id, poll.id);
  assert.equal(view.closedAt, now);

  const pollFrames = socket.frames.filter((frame) => frame.t === "poll.updated");
  assert.deepEqual(pollFrames.at(-1), {
    t: "poll.updated",
    conversationId: groupId,
    pollId: poll.id,
    action: "closed",
  });
  assert.equal(
    pollFrames.filter((frame) => frame.t === "poll.updated" && frame.action === "closed").length,
    1,
  );

  const lateVote = await api(harness, member, "POST", `/api/polls/${poll.id}/votes`, {
    optionIds: [optionId],
  });
  assert.equal(lateVote.statusCode, 409);
});

test("createPoll honours its now option and lands already-expired polls in the sweep", async (t) => {
  const harness = await makeHarness();
  t.after(() => harness.close());
  const owner = seedUser(harness, { handle: "owner" });
  const groupId = await createGroup(harness, owner, "Room");

  const now = Date.now();
  const created = createPoll(harness.db, harness.hub, {
    conversationId: groupId,
    createdBy: owner.id,
    kind: "fixed",
    choice: "multiple",
    question: "Old?",
    options: ["A", "B"],
    durationHours: 1,
    now: now - 2 * 3_600_000,
  });
  assert.equal(created.closesAt, now - 3_600_000);
  assert.equal(created.createdAt, now - 2 * 3_600_000);

  // Another poll that is still open must not be touched.
  const live = createPoll(harness.db, harness.hub, {
    conversationId: groupId,
    createdBy: owner.id,
    kind: "yes_no",
    choice: "single",
    question: "Live?",
  });

  assert.equal(closeExpired(harness.db, harness.hub, now), 1);
  assert.equal(getPoll(harness.db, owner.id, created.id).closedAt, now);
  assert.equal(getPoll(harness.db, owner.id, live.id).closedAt, null);
  assert.equal(closeExpired(harness.db, harness.hub, now), 0);
});
