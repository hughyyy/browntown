/**
 * Poll-close sweep: quorum of three, strict Yes majority (ties fail), applied
 * effects, recorded apply failures without undo, cancellation, and idempotence
 * (`FR-59`, `D-58`, `D-64`, `NFR-17`, `NFR-18`).
 */
import assert from "node:assert/strict";
import test from "node:test";
import { sweepProposals } from "../../src/server/actions/service.js";
import {
  api,
  captureLogger,
  createGroup,
  makeActionsHarness,
  seedUser,
  type Harness,
  type SeededUser,
} from "./helpers.js";

interface PollOptionShape {
  id: number;
  label: string;
}

interface PollShape {
  id: number;
  closedAt: number | null;
  options: PollOptionShape[];
}

interface ProposalShape {
  id: number;
  status: string;
  error: string | null;
  executedAt: number | null;
  pollId: number | null;
  params: Record<string, unknown>;
}

async function startProposal(
  harness: Harness,
  user: SeededUser,
  conversationId: number,
  kind: string,
  params: unknown,
): Promise<{ proposal: ProposalShape; poll: PollShape }> {
  const response = await api(
    harness,
    user,
    "POST",
    `/api/conversations/${conversationId}/actions`,
    { kind, params },
  );
  assert.equal(response.statusCode, 201, response.body);
  return response.json<{ proposal: ProposalShape; poll: PollShape }>();
}

async function vote(
  harness: Harness,
  user: SeededUser,
  poll: PollShape,
  yes: boolean,
): Promise<void> {
  const option = poll.options.find((row) => row.label === (yes ? "Yes" : "No"));
  assert.ok(option, "yes/no poll options exist");
  const response = await api(harness, user, "POST", `/api/polls/${poll.id}/votes`, {
    optionIds: [option.id],
  });
  assert.equal(response.statusCode, 200, response.body);
}

async function closePoll(
  harness: Harness,
  user: SeededUser,
  poll: PollShape,
): Promise<void> {
  const response = await api(harness, user, "POST", `/api/polls/${poll.id}/close`);
  assert.equal(response.statusCode, 200, response.body);
  assert.equal(response.json<{ poll: PollShape }>().poll.closedAt !== null, true);
}

async function readProposal(
  harness: Harness,
  viewer: SeededUser,
  proposalId: number,
): Promise<ProposalShape> {
  const response = await api(harness, viewer, "GET", `/api/proposals/${proposalId}`);
  assert.equal(response.statusCode, 200, response.body);
  return response.json<{ proposal: ProposalShape }>().proposal;
}

test("pass rule: quorum 3, strict Yes majority, tie and short votes cancel", async (t) => {
  const harness = await makeActionsHarness();
  t.after(() => harness.close());
  const owner = seedUser(harness, { handle: "owner" });
  const a = seedUser(harness, { handle: "a" });
  const b = seedUser(harness, { handle: "b" });
  const c = seedUser(harness, { handle: "c" });
  const groupId = await createGroup(harness, owner, "Room", [a.id, b.id, c.id]);
  const now = Date.now();

  // Two yes votes: quorum not met.
  const quorum = await startProposal(harness, owner, groupId, "suppress_member_flair", {
    userId: a.id,
  });
  await vote(harness, owner, quorum.poll, true);
  await vote(harness, b, quorum.poll, true);
  await closePoll(harness, owner, quorum.poll);
  assert.equal(sweepProposals(harness.db, harness.hub, now), 1);
  const quorumProposal = await readProposal(harness, owner, quorum.proposal.id);
  assert.equal(quorumProposal.status, "cancelled");
  assert.equal(quorumProposal.executedAt, null);
  assert.equal(quorumProposal.error, null);
  assert.equal(
    harness.db.get<{ n: number }>(
      `SELECT COUNT(*) AS n FROM flair_overrides WHERE user_id = ?`,
      a.id,
    )?.n,
    0,
  );

  // Four votes split 2-2: a tie fails yes > no.
  const tie = await startProposal(harness, owner, groupId, "suppress_member_flair", {
    userId: b.id,
  });
  await vote(harness, owner, tie.poll, true);
  await vote(harness, a, tie.poll, true);
  await vote(harness, b, tie.poll, false);
  await vote(harness, c, tie.poll, false);
  await closePoll(harness, owner, tie.poll);
  assert.equal(sweepProposals(harness.db, harness.hub, now), 1);
  const tieProposal = await readProposal(harness, owner, tie.proposal.id);
  assert.equal(tieProposal.status, "cancelled");
  assert.equal(
    harness.db.get<{ n: number }>(
      `SELECT COUNT(*) AS n FROM flair_overrides WHERE user_id = ?`,
      b.id,
    )?.n,
    0,
  );
});

test("passed proposal applies its effect once, records executed_at and emits events", async (t) => {
  const harness = await makeActionsHarness();
  t.after(() => harness.close());
  const owner = seedUser(harness, { handle: "owner" });
  const a = seedUser(harness, { handle: "a" });
  const b = seedUser(harness, { handle: "b" });
  const c = seedUser(harness, { handle: "c" });
  const groupId = await createGroup(harness, owner, "Room", [a.id, b.id, c.id]);
  const capture = captureLogger();

  const { proposal, poll } = await startProposal(
    harness,
    owner,
    groupId,
    "suppress_member_flair",
    { userId: c.id },
  );
  await vote(harness, owner, poll, true);
  await vote(harness, a, poll, true);
  await vote(harness, b, poll, false);

  // Still open: the sweep must leave the proposal alone.
  assert.equal(sweepProposals(harness.db, harness.hub, Date.now(), capture.logger), 0);
  assert.equal((await readProposal(harness, owner, proposal.id)).status, "open");
  assert.equal(
    harness.db.get<{ n: number }>(
      `SELECT COUNT(*) AS n FROM flair_overrides WHERE user_id = ?`,
      c.id,
    )?.n,
    0,
  );

  await closePoll(harness, owner, poll);
  const now = Date.now();
  assert.equal(sweepProposals(harness.db, harness.hub, now, capture.logger), 1);

  const applied = await readProposal(harness, a, proposal.id);
  assert.equal(applied.status, "applied");
  assert.equal(applied.error, null);
  assert.equal(applied.executedAt, now);
  assert.equal(
    harness.db.get<{ closed_at: number | null }>(
      `SELECT closed_at FROM polls WHERE id = ?`,
      poll.id,
    )?.closed_at !== null,
    true,
  );

  const override = harness.db.get<{
    user_id: number;
    kind: string;
    flair: string | null;
    expires_at: number;
    by_proposal: number | null;
    created_at: number;
  }>(
    `SELECT user_id, kind, flair, expires_at, by_proposal, created_at
       FROM flair_overrides WHERE user_id = ?`,
    c.id,
  );
  assert.deepEqual(override, {
    user_id: c.id,
    kind: "suppress",
    flair: null,
    expires_at: now + 8 * 3_600_000,
    by_proposal: proposal.id,
    created_at: now,
  });
  assert.ok(capture.events.includes("flair.suppressed"));
  assert.ok(capture.events.includes("action.applied"));

  // Idempotent: a second sweep does nothing and emits nothing.
  const eventCount = capture.events.length;
  assert.equal(sweepProposals(harness.db, harness.hub, now + 1_000, capture.logger), 0);
  assert.equal(capture.events.length, eventCount);
  assert.equal((await readProposal(harness, owner, proposal.id)).status, "applied");
  assert.equal(
    harness.db.get<{ expires_at: number }>(
      `SELECT expires_at FROM flair_overrides WHERE user_id = ?`,
      c.id,
    )?.expires_at,
    now + 8 * 3_600_000,
  );
});

test("failed effect records apply_failed with the error and nothing is undone", async (t) => {
  const harness = await makeActionsHarness();
  t.after(() => harness.close());
  const owner = seedUser(harness, { handle: "owner" });
  const a = seedUser(harness, { handle: "a" });
  const b = seedUser(harness, { handle: "b" });
  const groupId = await createGroup(harness, owner, "Room", [a.id, b.id]);
  const capture = captureLogger();

  // A group id is a valid existing conversation parameter, but applyEffect
  // requires a channel, so the passed proposal fails during execution.
  const { proposal, poll } = await startProposal(
    harness,
    owner,
    groupId,
    "set_channel_topic",
    { channelId: groupId, topic: "Not a channel" },
  );
  await vote(harness, owner, poll, true);
  await vote(harness, a, poll, true);
  await vote(harness, b, poll, true);
  await closePoll(harness, owner, poll);

  const now = Date.now();
  assert.equal(sweepProposals(harness.db, harness.hub, now, capture.logger), 1);
  const failed = await readProposal(harness, a, proposal.id);
  assert.equal(failed.status, "apply_failed");
  assert.match(failed.error ?? "", /channel/i);
  assert.equal(failed.executedAt, now);
  assert.equal(
    harness.db.get<{ topic: string | null }>(
      `SELECT topic FROM conversations WHERE id = ?`,
      groupId,
    )?.topic,
    null,
  );
  assert.ok(capture.events.includes("action.apply_failed"));
  assert.equal(capture.events.includes("action.applied"), false);

  // Nothing undoes the recorded failure or retries it on the next sweep.
  const eventCount = capture.events.length;
  assert.equal(sweepProposals(harness.db, harness.hub, now + 1_000, capture.logger), 0);
  assert.equal(capture.events.length, eventCount);
  const again = await readProposal(harness, owner, proposal.id);
  assert.equal(again.status, "apply_failed");
  assert.equal(again.error, failed.error);
});
