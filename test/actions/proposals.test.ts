/**
 * Proposing actions: group-only membership, catalogue lookup, descriptor
 * validation, single charge (`action_propose` only, no `poll_create`), the
 * attached yes/no poll and proposal reads (`FR-59`, `FR-62`, `NFR-17`).
 */
import assert from "node:assert/strict";
import test from "node:test";
import { proposeAction } from "../../src/server/actions/service.js";
import { insertDraftAttachment } from "../../src/server/media/attachments.js";
import {
  api,
  captureLogger,
  connect,
  createGroup,
  makeActionsHarness,
  seedUser,
  type ErrorShape,
  type Harness,
  type SeededUser,
} from "./helpers.js";

interface PollOptionShape {
  id: number;
  label: string;
  addedBy: number | null;
  votes: number;
  voters: number[];
}

interface PollShape {
  id: number;
  conversationId: number;
  createdBy: number;
  kind: string;
  choice: string;
  question: string;
  closesAt: number;
  closedAt: number | null;
  createdAt: number;
  options: PollOptionShape[];
  myVotes: number[];
}

interface ProposalShape {
  id: number;
  actionId: number;
  kind: string;
  conversationId: number;
  proposedBy: number;
  params: Record<string, unknown>;
  pollId: number | null;
  status: string;
  error: string | null;
  createdAt: number;
  executedAt: number | null;
}

interface ActionShape {
  id: number;
  kind: string;
  enabled: boolean;
}

async function propose(
  harness: Harness,
  user: SeededUser,
  conversationId: number,
  payload: unknown,
) {
  return api(harness, user, "POST", `/api/conversations/${conversationId}/actions`, payload);
}

function attachment(
  harness: Harness,
  uploadedBy: number,
  kind: "image" | "gif" | "voice",
  now = Date.now(),
): number {
  return insertDraftAttachment(
    harness.db,
    { uploadedBy, kind, storageKey: `202612/${kind}-${now}.webp`, mime: "image/webp", bytes: 10 },
    now,
  );
}

test("proposal creation charges once, broadcasts the poll and serves membership-checked reads", async (t) => {
  const harness = await makeActionsHarness();
  t.after(() => harness.close());
  const admin = seedUser(harness, { handle: "admin", isAdmin: true });
  const owner = seedUser(harness, { handle: "owner" });
  const member = seedUser(harness, { handle: "member" });
  const outsider = seedUser(harness, { handle: "outsider" });
  const groupId = await createGroup(harness, owner, "Room", [member.id]);
  const socket = connect(harness, owner);

  const beforeTokens = await api(harness, member, "GET", "/api/tokens/me");
  assert.equal(beforeTokens.statusCode, 200);
  assert.equal(beforeTokens.json<{ balance: { balance: number } }>().balance.balance, 50);

  const response = await propose(harness, member, groupId, {
    kind: "suppress_member_flair",
    params: { userId: member.id },
  });
  assert.equal(response.statusCode, 201, response.body);
  const { proposal, poll } = response.json<{ proposal: ProposalShape; poll: PollShape }>();

  assert.equal(proposal.kind, "suppress_member_flair");
  assert.equal(proposal.conversationId, groupId);
  assert.equal(proposal.proposedBy, member.id);
  assert.equal(proposal.status, "open");
  assert.equal(proposal.pollId, poll.id);
  assert.equal(proposal.error, null);
  assert.equal(proposal.executedAt, null);
  assert.deepEqual(proposal.params, { userId: member.id, durationHours: 8 });
  assert.ok(proposal.actionId > 0);

  assert.equal(poll.kind, "yes_no");
  assert.equal(poll.choice, "single");
  assert.equal(poll.conversationId, groupId);
  assert.equal(poll.createdBy, member.id);
  assert.equal(poll.closedAt, null);
  assert.deepEqual(
    poll.options.map((option) => option.label),
    ["Yes", "No"],
  );
  assert.ok(poll.question.includes("Suppress member flair"));
  assert.ok(poll.question.includes(`userId=${member.id}`));
  assert.ok(poll.question.includes("durationHours=8"));
  assert.ok(Array.from(poll.question).length <= 200);

  const pollFrames = socket.frames.filter((frame) => frame.t === "poll.updated");
  assert.deepEqual(pollFrames.at(-1), {
    t: "poll.updated",
    conversationId: groupId,
    pollId: poll.id,
    action: "created",
  });

  // Only the action's default_cost is charged; createPoll(charge:false) adds no poll fee.
  const ledger = harness.db.all<{
    reason: string;
    delta: number;
    ref_type: string | null;
    ref_id: string | null;
  }>(
    `SELECT reason, delta, ref_type, ref_id FROM token_ledger
      WHERE user_id = ? ORDER BY id`,
    member.id,
  );
  const actionSpends = ledger.filter((row) => row.reason === "action_propose");
  assert.equal(actionSpends.length, 1);
  assert.deepEqual(actionSpends[0], {
    reason: "action_propose",
    delta: -5,
    ref_type: "action_proposal",
    ref_id: String(proposal.id),
  });
  assert.equal(
    harness.db.get<{ n: number }>(
      `SELECT COUNT(*) AS n FROM token_ledger WHERE user_id = ? AND reason = 'poll_create'`,
      member.id,
    )?.n,
    0,
  );
  const afterTokens = await api(harness, member, "GET", "/api/tokens/me");
  assert.equal(afterTokens.json<{ balance: { balance: number } }>().balance.balance, 45);

  // Reads are membership-checked both for proposals and the attached poll.
  const list = await api(harness, owner, "GET", `/api/conversations/${groupId}/proposals`);
  assert.equal(list.statusCode, 200, list.body);
  assert.deepEqual(
    list.json<{ proposals: ProposalShape[] }>().proposals.map((row) => row.id),
    [proposal.id],
  );

  const detail = await api(harness, owner, "GET", `/api/proposals/${proposal.id}`);
  assert.equal(detail.statusCode, 200, detail.body);
  const detailBody = detail.json<{ proposal: ProposalShape; poll: PollShape | null }>();
  assert.equal(detailBody.proposal.id, proposal.id);
  assert.equal(detailBody.poll?.id, poll.id);
  assert.deepEqual(detailBody.poll?.options, poll.options);

  for (const url of [
    `/api/conversations/${groupId}/proposals`,
    `/api/proposals/${proposal.id}`,
  ]) {
    const hidden = await api(harness, outsider, "GET", url);
    assert.equal(hidden.statusCode, 404, `${url} must hide groups from non-members`);
  }
  const missing = await api(harness, owner, "GET", "/api/proposals/99999");
  assert.equal(missing.statusCode, 404);

  // Non-members cannot propose; groups only.
  const outsiderPropose = await propose(harness, outsider, groupId, {
    kind: "suppress_member_flair",
    params: { userId: member.id },
  });
  assert.equal(outsiderPropose.statusCode, 404);

  const dmResponse = await api(harness, owner, "POST", "/api/conversations", {
    kind: "dm",
    userId: member.id,
  });
  assert.equal(dmResponse.statusCode, 201);
  const dmId = dmResponse.json<{ conversation: { id: number } }>().conversation.id;
  const dmPropose = await propose(harness, owner, dmId, {
    kind: "suppress_member_flair",
    params: { userId: member.id },
  });
  assert.equal(dmPropose.statusCode, 400);
  assert.equal(dmPropose.json<ErrorShape>().error.code, "not_group");
  const dmList = await api(harness, owner, "GET", `/api/conversations/${dmId}/proposals`);
  assert.equal(dmList.statusCode, 400);

  const channelResponse = await api(harness, admin, "POST", "/api/conversations", {
    kind: "channel",
    name: "News",
  });
  assert.equal(channelResponse.statusCode, 201);
  const channelId = channelResponse.json<{ conversation: { id: number } }>().conversation.id;
  const channelPropose = await propose(harness, member, channelId, {
    kind: "suppress_member_flair",
    params: { userId: member.id },
  });
  assert.equal(channelPropose.statusCode, 400);
  assert.equal(channelPropose.json<ErrorShape>().error.code, "not_group");
  const channelList = await api(harness, member, "GET", `/api/conversations/${channelId}/proposals`);
  assert.equal(channelList.statusCode, 400);
});

test("proposal validation refuses unknown/disabled actions and bad parameters without charging", async (t) => {
  const harness = await makeActionsHarness();
  t.after(() => harness.close());
  const admin = seedUser(harness, { handle: "admin", isAdmin: true });
  const owner = seedUser(harness, { handle: "owner" });
  const member = seedUser(harness, { handle: "member" });
  const groupId = await createGroup(harness, owner, "Room", [member.id]);
  const channelResponse = await api(harness, admin, "POST", "/api/conversations", {
    kind: "channel",
    name: "News",
  });
  const channelId = channelResponse.json<{ conversation: { id: number } }>().conversation.id;
  const gifId = attachment(harness, member.id, "gif");
  const imageId = attachment(harness, member.id, "image");

  const adminList = await api(harness, admin, "GET", "/api/admin/actions");
  const actions = adminList.json<{ actions: ActionShape[] }>().actions;
  const suppress = actions.find((action) => action.kind === "suppress_member_flair");
  const overwrite = actions.find((action) => action.kind === "overwrite_member_flair");
  assert.ok(suppress);
  assert.ok(overwrite);

  const unknown = await propose(harness, owner, groupId, { kind: "not_a_kind", params: {} });
  assert.equal(unknown.statusCode, 404);
  assert.equal(unknown.json<ErrorShape>().error.code, "action_not_found");

  const disabled = await api(harness, admin, "PATCH", `/api/admin/actions/${suppress.id}`, {
    enabled: false,
  });
  assert.equal(disabled.statusCode, 200, disabled.body);
  const disabledPropose = await propose(harness, owner, groupId, {
    kind: "suppress_member_flair",
    params: { userId: member.id },
  });
  assert.equal(disabledPropose.statusCode, 400);
  assert.equal(disabledPropose.json<ErrorShape>().error.code, "action_disabled");
  await api(harness, admin, "PATCH", `/api/admin/actions/${suppress.id}`, { enabled: true });

  const proposalCount = () =>
    harness.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM action_proposals`)?.n ?? 0;
  const pollCount = () =>
    harness.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM polls`)?.n ?? 0;
  const actionSpendCount = () =>
    harness.db.get<{ n: number }>(
      `SELECT COUNT(*) AS n FROM token_ledger WHERE user_id = ? AND reason = 'action_propose'`,
      owner.id,
    )?.n ?? 0;
  const before = {
    proposals: proposalCount(),
    polls: pollCount(),
    spends: actionSpendCount(),
  };

  const badBodies: Array<{ kind: string; params: unknown }> = [
    { kind: "suppress_member_flair", params: null },
    { kind: "suppress_member_flair", params: [] },
    { kind: "suppress_member_flair", params: {} },
    { kind: "suppress_member_flair", params: { userId: member.id, extra: 1 } },
    { kind: "suppress_member_flair", params: { userId: 99999 } },
    { kind: "suppress_member_flair", params: { userId: member.id, durationHours: 0 } },
    { kind: "suppress_member_flair", params: { userId: member.id, durationHours: -2 } },
    { kind: "suppress_member_flair", params: { userId: member.id, durationHours: "8" } },
    { kind: "set_member_flair", params: { userId: member.id, flair: "x".repeat(17) } },
    { kind: "set_channel_topic", params: { channelId: 99999, topic: "Hi" } },
    { kind: "set_channel_topic", params: { channelId, topic: "x".repeat(141) } },
    { kind: "set_channel_background", params: { channelId, mediaId: 99999 } },
    { kind: "set_channel_background", params: { channelId, mediaId: gifId } },
    { kind: "set_member_voice", params: { userId: member.id, voice: 123 } },
    { kind: "set_member_voice", params: { userId: member.id, voice: "v".repeat(33) } },
  ];

  for (const body of badBodies) {
    const response = await propose(harness, owner, groupId, body);
    assert.equal(response.statusCode, 400, `${JSON.stringify(body)} must be refused`);
    assert.equal(response.json<ErrorShape>().error.code, "validation");
  }
  assert.deepEqual(
    { proposals: proposalCount(), polls: pollCount(), spends: actionSpendCount() },
    before,
  );

  // A valid image attachment is accepted for a media parameter.
  const validMedia = await propose(harness, owner, groupId, {
    kind: "set_channel_background",
    params: { channelId, mediaId: imageId },
  });
  assert.equal(validMedia.statusCode, 201, validMedia.body);
  const mediaProposal = validMedia.json<{ proposal: ProposalShape }>().proposal;
  assert.deepEqual(mediaProposal.params, { channelId, mediaId: imageId });

  // Insufficient tokens refuses the proposal atomically and charges nothing.
  const raised = await api(harness, admin, "PATCH", `/api/admin/actions/${overwrite.id}`, {
    defaultCost: 100,
  });
  assert.equal(raised.statusCode, 200, raised.body);
  const balanceBefore = await api(harness, member, "GET", "/api/tokens/me");
  const beforeRefusal = {
    proposals: proposalCount(),
    polls: pollCount(),
    spends: harness.db.get<{ n: number }>(
      `SELECT COUNT(*) AS n FROM token_ledger WHERE user_id = ? AND reason = 'action_propose'`,
      member.id,
    )?.n ?? 0,
  };
  const refused = await propose(harness, member, groupId, {
    kind: "overwrite_member_flair",
    params: { userId: member.id, flair: "Champ" },
  });
  assert.equal(refused.statusCode, 409);
  assert.equal(refused.json<ErrorShape>().error.code, "insufficient_tokens");
  assert.deepEqual(
    {
      proposals: proposalCount(),
      polls: pollCount(),
      spends:
        harness.db.get<{ n: number }>(
          `SELECT COUNT(*) AS n FROM token_ledger WHERE user_id = ? AND reason = 'action_propose'`,
          member.id,
        )?.n ?? 0,
    },
    beforeRefusal,
  );
  const balanceAfter = await api(harness, member, "GET", "/api/tokens/me");
  assert.equal(
    balanceAfter.json<{ balance: { balance: number } }>().balance.balance,
    balanceBefore.json<{ balance: { balance: number } }>().balance.balance,
  );
});

test("proposeAction emits action.proposed and poll.created and accepts now", async (t) => {
  const harness = await makeActionsHarness();
  t.after(() => harness.close());
  const owner = seedUser(harness, { handle: "owner" });
  const member = seedUser(harness, { handle: "member" });
  const groupId = await createGroup(harness, owner, "Room", [member.id]);
  const capture = captureLogger();
  const now = Date.parse("2026-12-22T10:00:00.000Z");

  const result = proposeAction(
    harness.db,
    harness.hub,
    {
      conversationId: groupId,
      proposedBy: owner.id,
      kind: "set_member_flair",
      params: { userId: member.id, flair: "  Star  " },
      now,
    },
    capture.logger,
  );

  assert.deepEqual(result.proposal.params, { userId: member.id, flair: "Star" });
  assert.equal(result.proposal.createdAt, now);
  assert.equal(result.poll.createdAt, now);
  assert.equal(result.poll.closesAt, now + 24 * 3_600_000);
  assert.deepEqual(capture.events, ["poll.created", "action.proposed"]);

  const spends = harness.db.all<{ reason: string; delta: number; ref_id: string | null }>(
    `SELECT reason, delta, ref_id FROM token_ledger WHERE user_id = ? ORDER BY id`,
    owner.id,
  );
  assert.deepEqual(
    spends.filter((row) => row.reason === "poll_create"),
    [],
  );
  const actionSpends = spends.filter((row) => row.reason === "action_propose");
  assert.equal(actionSpends.length, 1);
  assert.equal(actionSpends[0]?.delta, -5);
  assert.equal(actionSpends[0]?.ref_id, String(result.proposal.id));
});
