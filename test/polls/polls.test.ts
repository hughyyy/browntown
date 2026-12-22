/**
 * Polls: creation rules, tokens, voting, member-added options, close rights,
 * 404s for non-members, and live `poll.updated` frames (FR-53, FR-54).
 */
import assert from "node:assert/strict";
import test from "node:test";
import { LOG_BUFFER_LIMIT, logBuffer } from "../../src/server/admin/log-buffer.js";
import * as pollService from "../../src/server/polls/service.js";
import {
  api,
  connect,
  createGroup,
  makeHarness,
  seedUser,
  type Harness,
  type PollShape,
  type SeededUser,
} from "./helpers.js";

interface ErrorShape {
  error: { code: string; message: string };
}

async function startGroup(
  harness: Harness,
  owner: SeededUser,
  members: SeededUser[] = [],
): Promise<number> {
  return createGroup(
    harness,
    owner,
    "Room",
    members.map((member) => member.id),
  );
}

function createPollRequest(
  harness: Harness,
  user: SeededUser,
  conversationId: number,
  payload: unknown,
) {
  return api(harness, user, "POST", `/api/conversations/${conversationId}/polls`, payload);
}

test("service module exports exactly the contract functions", () => {
  assert.deepEqual(Object.keys(pollService).sort(), [
    "addOption",
    "closeExpired",
    "closePoll",
    "createPoll",
    "getPoll",
    "listPolls",
    "vote",
  ]);
});

test("yes_no, fixed and open creation rules", async (t) => {
  const harness = await makeHarness();
  t.after(() => harness.close());
  const owner = seedUser(harness, { handle: "owner" });
  const member = seedUser(harness, { handle: "member" });
  const groupId = await startGroup(harness, owner, [member]);

  // yes_no creates Yes/No, 24h by default, and ignores no options.
  const yesNo = await createPollRequest(harness, owner, groupId, {
    kind: "yes_no",
    choice: "single",
    question: "  Pizza tonight?  ",
  });
  assert.equal(yesNo.statusCode, 201);
  const yesNoPoll = yesNo.json<{ poll: PollShape }>().poll;
  assert.equal(yesNoPoll.question, "Pizza tonight?");
  assert.deepEqual(
    yesNoPoll.options.map((option) => option.label),
    ["Yes", "No"],
  );
  assert.equal(yesNoPoll.options.every((option) => option.addedBy === null), true);
  assert.equal(yesNoPoll.closesAt - yesNoPoll.createdAt, 24 * 3_600_000);
  assert.equal(yesNoPoll.closedAt, null);
  assert.deepEqual(yesNoPoll.myVotes, []);

  const yesNoWithOptions = await createPollRequest(harness, owner, groupId, {
    kind: "yes_no",
    choice: "single",
    question: "Q?",
    options: ["A"],
  });
  assert.equal(yesNoWithOptions.statusCode, 400);

  // fixed needs 2-10 options, each <= 80 chars and unique.
  const fixed = await createPollRequest(harness, owner, groupId, {
    kind: "fixed",
    choice: "multiple",
    question: "Colour?",
    options: [" Red ", "Blue"],
    durationHours: 48,
  });
  assert.equal(fixed.statusCode, 201);
  const fixedPoll = fixed.json<{ poll: PollShape }>().poll;
  assert.deepEqual(
    fixedPoll.options.map((option) => option.label),
    ["Red", "Blue"],
  );
  assert.equal(fixedPoll.closesAt - fixedPoll.createdAt, 48 * 3_600_000);

  for (const options of [
    ["only-one"],
    Array.from({ length: 11 }, (_, i) => `Option ${i}`),
    ["A", "a"],
    ["x".repeat(81), "B"],
  ]) {
    const bad = await createPollRequest(harness, owner, groupId, {
      kind: "fixed",
      choice: "single",
      question: "Bad options?",
      options,
    });
    assert.equal(bad.statusCode, 400, `options ${JSON.stringify(options)} must be refused`);
  }

  const longQuestion = await createPollRequest(harness, owner, groupId, {
    kind: "yes_no",
    choice: "single",
    question: "q".repeat(201),
  });
  assert.equal(longQuestion.statusCode, 400);

  const tooLongDuration = await createPollRequest(harness, owner, groupId, {
    kind: "yes_no",
    choice: "single",
    question: "Too long?",
    durationHours: 169,
  });
  assert.equal(tooLongDuration.statusCode, 400);

  // open starts without options and accepts initial ones too.
  const open = await createPollRequest(harness, owner, groupId, {
    kind: "open",
    choice: "single",
    question: "Where?",
  });
  assert.equal(open.statusCode, 201);
  assert.deepEqual(open.json<{ poll: PollShape }>().poll.options, []);

  const openWithInitial = await createPollRequest(harness, owner, groupId, {
    kind: "open",
    choice: "multiple",
    question: "Which?",
    options: ["Alpha"],
  });
  assert.equal(openWithInitial.statusCode, 201);
  assert.deepEqual(
    openWithInitial.json<{ poll: PollShape }>().poll.options.map((option) => option.label),
    ["Alpha"],
  );

  // Listing returns the group's polls, newest first.
  const listed = await api(harness, member, "GET", `/api/conversations/${groupId}/polls`);
  assert.equal(listed.statusCode, 200);
  const polls = listed.json<{ polls: PollShape[] }>().polls;
  assert.deepEqual(
    polls.map((poll) => poll.id),
    [...polls.map((poll) => poll.id)].sort((a, b) => b - a),
  );
  assert.ok(polls.length >= 4);

  // Groups only: a DM answers not_group, not_found for outsiders.
  const dmResponse = await api(harness, owner, "POST", "/api/conversations", {
    kind: "dm",
    userId: member.id,
  });
  assert.equal(dmResponse.statusCode, 201);
  const dmId = dmResponse.json<{ conversation: { id: number } }>().conversation.id;
  const dmPoll = await createPollRequest(harness, owner, dmId, {
    kind: "yes_no",
    choice: "single",
    question: "DM poll?",
  });
  assert.equal(dmPoll.statusCode, 400);
  assert.equal(dmPoll.json<ErrorShape>().error.code, "not_group");

  const dmList = await api(harness, owner, "GET", `/api/conversations/${dmId}/polls`);
  assert.equal(dmList.statusCode, 400);
  assert.equal(dmList.json<ErrorShape>().error.code, "not_group");
});

test("creation charges poll_create_cost in one transaction and refuses insufficient tokens", async (t) => {
  const harness = await makeHarness();
  t.after(() => harness.close());
  const owner = seedUser(harness, { handle: "owner" });
  const groupId = await startGroup(harness, owner);

  const created = await createPollRequest(harness, owner, groupId, {
    kind: "yes_no",
    choice: "single",
    question: "Afford it?",
  });
  assert.equal(created.statusCode, 201);
  const poll = created.json<{ poll: PollShape }>().poll;

  const spendRow = harness.db.get<{ delta: number; ref_type: string; ref_id: string }>(
    `SELECT delta, ref_type, ref_id FROM token_ledger
      WHERE user_id = ? AND reason = 'poll_create'`,
    owner.id,
  );
  assert.equal(spendRow?.delta, -5);
  assert.equal(spendRow?.ref_type, "poll");
  assert.equal(spendRow?.ref_id, String(poll.id));

  // Price above the daily grant: refused, no poll and no spend left behind.
  harness.db.run(`UPDATE governance_settings SET value = 100 WHERE key = 'poll_create_cost'`);
  const beforeCount = harness.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM polls`)?.n;
  const refused = await createPollRequest(harness, owner, groupId, {
    kind: "yes_no",
    choice: "single",
    question: "Too expensive?",
  });
  assert.equal(refused.statusCode, 409);
  assert.equal(refused.json<ErrorShape>().error.code, "insufficient_tokens");
  const afterCount = harness.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM polls`)?.n;
  assert.equal(afterCount, beforeCount);
  const spends = harness.db.get<{ n: number }>(
    `SELECT COUNT(*) AS n FROM token_ledger WHERE user_id = ? AND reason = 'poll_create'`,
    owner.id,
  )?.n;
  assert.equal(spends, 1);
});

test("single vs multiple voting and vote changes", async (t) => {
  const harness = await makeHarness();
  t.after(() => harness.close());
  const owner = seedUser(harness, { handle: "owner" });
  const member = seedUser(harness, { handle: "member" });
  const groupId = await startGroup(harness, owner, [member]);

  const single = (
    await createPollRequest(harness, owner, groupId, {
      kind: "fixed",
      choice: "single",
      question: "Pick one",
      options: ["A", "B", "C"],
    })
  ).json<{ poll: PollShape }>().poll;
  const [a, b, c] = single.options;
  const voteUrl = `/api/polls/${single.id}/votes`;

  const first = await api(harness, member, "POST", voteUrl, { optionIds: [a.id] });
  assert.equal(first.statusCode, 200);
  assert.deepEqual(first.json<{ poll: PollShape }>().poll.myVotes, [a.id]);

  const changed = await api(harness, member, "POST", voteUrl, { optionIds: [c.id] });
  assert.equal(changed.statusCode, 200);
  const changedPoll = changed.json<{ poll: PollShape }>().poll;
  assert.deepEqual(changedPoll.myVotes, [c.id]);
  assert.deepEqual(
    changedPoll.options.map((option) => [option.label, option.votes, option.voters]),
    [
      ["A", 0, []],
      ["B", 0, []],
      ["C", 1, [member.id]],
    ],
  );

  const tooMany = await api(harness, member, "POST", voteUrl, { optionIds: [a.id, b.id] });
  assert.equal(tooMany.statusCode, 400);
  const none = await api(harness, member, "POST", voteUrl, { optionIds: [] });
  assert.equal(none.statusCode, 400);
  const foreign = await api(harness, owner, "POST", voteUrl, { optionIds: [999_999] });
  assert.equal(foreign.statusCode, 400);

  const multi = (
    await createPollRequest(harness, owner, groupId, {
      kind: "fixed",
      choice: "multiple",
      question: "Pick many",
      options: ["A", "B", "C"],
    })
  ).json<{ poll: PollShape }>().poll;
  const [ma, mb] = multi.options;
  const multiUrl = `/api/polls/${multi.id}/votes`;

  const both = await api(harness, member, "POST", multiUrl, { optionIds: [ma.id, mb.id] });
  assert.equal(both.statusCode, 200);
  assert.deepEqual(both.json<{ poll: PollShape }>().poll.myVotes, [ma.id, mb.id]);

  const reduced = await api(harness, member, "POST", multiUrl, { optionIds: [mb.id] });
  assert.equal(reduced.statusCode, 200);
  const reducedPoll = reduced.json<{ poll: PollShape }>().poll;
  assert.deepEqual(reducedPoll.myVotes, [mb.id]);
  assert.equal(reducedPoll.options[0].votes, 0);
  assert.equal(reducedPoll.options[1].votes, 1);

  const ownersView = await api(harness, owner, "GET", `/api/polls/${multi.id}`);
  assert.equal(ownersView.statusCode, 200);
  assert.deepEqual(ownersView.json<{ poll: PollShape }>().poll.myVotes, []);
  assert.deepEqual(ownersView.json<{ poll: PollShape }>().poll.options[1].voters, [member.id]);
});

test("open polls accept member options, refuse duplicates and non-open polls", async (t) => {
  const harness = await makeHarness();
  t.after(() => harness.close());
  const owner = seedUser(harness, { handle: "owner" });
  const member = seedUser(harness, { handle: "member" });
  const groupId = await startGroup(harness, owner, [member]);

  const open = (
    await createPollRequest(harness, owner, groupId, {
      kind: "open",
      choice: "single",
      question: "Lunch?",
    })
  ).json<{ poll: PollShape }>().poll;
  const optionsUrl = `/api/polls/${open.id}/options`;

  const added = await api(harness, member, "POST", optionsUrl, { label: "  Sushi  " });
  assert.equal(added.statusCode, 200);
  const addedPoll = added.json<{ poll: PollShape }>().poll;
  assert.equal(addedPoll.options.length, 1);
  assert.equal(addedPoll.options[0].label, "Sushi");
  assert.equal(addedPoll.options[0].addedBy, member.id);

  const duplicate = await api(harness, owner, "POST", optionsUrl, { label: "sushi" });
  assert.equal(duplicate.statusCode, 409);
  assert.equal(duplicate.json<ErrorShape>().error.code, "duplicate_option");

  const tooLong = await api(harness, member, "POST", optionsUrl, { label: "x".repeat(81) });
  assert.equal(tooLong.statusCode, 400);

  const fixed = (
    await createPollRequest(harness, owner, groupId, {
      kind: "fixed",
      choice: "single",
      question: "Fixed",
      options: ["A", "B"],
    })
  ).json<{ poll: PollShape }>().poll;
  const fixedAdd = await api(harness, member, "POST", `/api/polls/${fixed.id}/options`, {
    label: "C",
  });
  assert.equal(fixedAdd.statusCode, 409);
  assert.equal(fixedAdd.json<ErrorShape>().error.code, "not_open");
});

test("closing: permissions, idempotency, and 409s after close", async (t) => {
  const harness = await makeHarness();
  t.after(() => harness.close());
  const owner = seedUser(harness, { handle: "owner" });
  const creator = seedUser(harness, { handle: "creator" });
  const other = seedUser(harness, { handle: "other" });
  const admin = seedUser(harness, { handle: "admin", isAdmin: true });
  const outsiderAdmin = seedUser(harness, { handle: "outsiderAdmin", isAdmin: true });
  const groupId = await startGroup(harness, owner, [creator, other, admin]);

  const openPoll = (
    await createPollRequest(harness, creator, groupId, {
      kind: "open",
      choice: "single",
      question: "Close me?",
    })
  ).json<{ poll: PollShape }>().poll;

  const unauthorized = await api(harness, other, "POST", `/api/polls/${openPoll.id}/close`);
  assert.equal(unauthorized.statusCode, 403);
  assert.equal(unauthorized.json<ErrorShape>().error.code, "forbidden");

  // A site admin outside the group still cannot see or close it.
  const outsiderClose = await api(
    harness,
    outsiderAdmin,
    "POST",
    `/api/polls/${openPoll.id}/close`,
  );
  assert.equal(outsiderClose.statusCode, 404);

  const closed = await api(harness, creator, "POST", `/api/polls/${openPoll.id}/close`);
  assert.equal(closed.statusCode, 200);
  const closedPoll = closed.json<{ poll: PollShape }>().poll;
  assert.ok(closedPoll.closedAt !== null);

  const closedAgain = await api(harness, owner, "POST", `/api/polls/${openPoll.id}/close`);
  assert.equal(closedAgain.statusCode, 200);
  assert.equal(closedAgain.json<{ poll: PollShape }>().poll.closedAt, closedPoll.closedAt);

  const afterClose = await api(harness, creator, "POST", `/api/polls/${openPoll.id}/votes`, {
    optionIds: [1],
  });
  assert.equal(afterClose.statusCode, 409);
  assert.equal(afterClose.json<ErrorShape>().error.code, "poll_closed");

  const optionAfterClose = await api(
    harness,
    creator,
    "POST",
    `/api/polls/${openPoll.id}/options`,
    { label: "Late" },
  );
  assert.equal(optionAfterClose.statusCode, 409);
  assert.equal(optionAfterClose.json<ErrorShape>().error.code, "poll_closed");

  // The group owner can close a poll created by someone else.
  const ownerCloses = (
    await createPollRequest(harness, creator, groupId, {
      kind: "yes_no",
      choice: "single",
      question: "Owner closes",
    })
  ).json<{ poll: PollShape }>().poll;
  const ownerClosed = await api(harness, owner, "POST", `/api/polls/${ownerCloses.id}/close`);
  assert.equal(ownerClosed.statusCode, 200);
  assert.ok(ownerClosed.json<{ poll: PollShape }>().poll.closedAt !== null);

  // A site admin who is a member can close as well.
  const adminCloses = (
    await createPollRequest(harness, creator, groupId, {
      kind: "yes_no",
      choice: "single",
      question: "Admin closes",
    })
  ).json<{ poll: PollShape }>().poll;
  const adminClosed = await api(harness, admin, "POST", `/api/polls/${adminCloses.id}/close`);
  assert.equal(adminClosed.statusCode, 200);
  assert.ok(adminClosed.json<{ poll: PollShape }>().poll.closedAt !== null);
});

test("non-members get 404 on every poll route", async (t) => {
  const harness = await makeHarness();
  t.after(() => harness.close());
  const owner = seedUser(harness, { handle: "owner" });
  const outsider = seedUser(harness, { handle: "outsider" });
  const groupId = await startGroup(harness, owner);

  const poll = (
    await createPollRequest(harness, owner, groupId, {
      kind: "open",
      choice: "single",
      question: "Private?",
    })
  ).json<{ poll: PollShape }>().poll;

  const create = await createPollRequest(harness, outsider, groupId, {
    kind: "yes_no",
    choice: "single",
    question: "Sneak?",
  });
  assert.equal(create.statusCode, 404);

  const list = await api(harness, outsider, "GET", `/api/conversations/${groupId}/polls`);
  assert.equal(list.statusCode, 404);

  const get = await api(harness, outsider, "GET", `/api/polls/${poll.id}`);
  assert.equal(get.statusCode, 404);

  const vote = await api(harness, outsider, "POST", `/api/polls/${poll.id}/votes`, {
    optionIds: [1],
  });
  assert.equal(vote.statusCode, 404);

  const addOption = await api(harness, outsider, "POST", `/api/polls/${poll.id}/options`, {
    label: "Nope",
  });
  assert.equal(addOption.statusCode, 404);

  const close = await api(harness, outsider, "POST", `/api/polls/${poll.id}/close`);
  assert.equal(close.statusCode, 404);

  const anonymous = await api(harness, null, "GET", `/api/polls/${poll.id}`);
  assert.equal(anonymous.statusCode, 401);
  assert.equal(anonymous.json<ErrorShape>().error.code, "unauthenticated");
});

test("poll.updated frames reach group sockets with the right action", async (t) => {
  const harness = await makeHarness();
  t.after(() => harness.close());
  const owner = seedUser(harness, { handle: "owner" });
  const member = seedUser(harness, { handle: "member" });
  const outsider = seedUser(harness, { handle: "outsider" });
  const groupId = await startGroup(harness, owner, [member]);
  const ownerSocket = connect(harness, owner);
  const outsiderSocket = connect(harness, outsider);

  const created = await createPollRequest(harness, owner, groupId, {
    kind: "open",
    choice: "single",
    question: "Live?",
  });
  assert.equal(created.statusCode, 201);
  const poll = created.json<{ poll: PollShape }>().poll;

  const frames = () => ownerSocket.frames.filter((frame) => frame.t === "poll.updated");
  assert.deepEqual(frames().at(-1), {
    t: "poll.updated",
    conversationId: groupId,
    pollId: poll.id,
    action: "created",
  });

  const voted = await api(harness, member, "POST", `/api/polls/${poll.id}/options`, {
    label: "Option A",
  });
  assert.equal(voted.statusCode, 200);
  const optionId = voted.json<{ poll: PollShape }>().poll.options[0].id;
  assert.equal(frames().at(-1)?.t === "poll.updated" && frames().at(-1)?.action, "option");

  const voteRes = await api(harness, member, "POST", `/api/polls/${poll.id}/votes`, {
    optionIds: [optionId],
  });
  assert.equal(voteRes.statusCode, 200);
  assert.equal(frames().at(-1)?.t === "poll.updated" && frames().at(-1)?.action, "voted");

  const closed = await api(harness, owner, "POST", `/api/polls/${poll.id}/close`);
  assert.equal(closed.statusCode, 200);
  assert.equal(frames().at(-1)?.t === "poll.updated" && frames().at(-1)?.action, "closed");

  assert.equal(outsiderSocket.frames.length, 0);
});

test("poll events emit with ids and no message bodies", async (t) => {
  const harness = await makeHarness({ logLevel: "info" });
  t.after(() => harness.close());
  const owner = seedUser(harness, { handle: "owner" });
  const groupId = await startGroup(harness, owner);

  const created = await createPollRequest(harness, owner, groupId, {
    kind: "open",
    choice: "single",
    question: "Secret question text",
  });
  assert.equal(created.statusCode, 201);
  const poll = created.json<{ poll: PollShape }>().poll;

  await api(harness, owner, "POST", `/api/polls/${poll.id}/options`, { label: "Option A" });
  const withOption = await api(harness, owner, "GET", `/api/polls/${poll.id}`);
  assert.equal(withOption.statusCode, 200);
  const optionId = withOption.json<{ poll: PollShape }>().poll.options[0].id;
  await api(harness, owner, "POST", `/api/polls/${poll.id}/votes`, { optionIds: [optionId] });
  await api(harness, owner, "POST", `/api/polls/${poll.id}/close`);

  const lines = logBuffer
    .recent(LOG_BUFFER_LIMIT)
    .filter((line) => line["pollId"] === poll.id);
  const byEvent = (event: string) => lines.filter((line) => line.event === event);
  assert.equal(byEvent("poll.created").length, 1);
  assert.equal(byEvent("poll.option_added").length, 1);
  assert.equal(byEvent("poll.voted").length, 1);
  assert.equal(byEvent("poll.closed").length, 1);
  assert.equal(byEvent("poll.created")[0]?.conversationId, groupId);
  assert.equal(byEvent("poll.created")[0]?.createdBy, owner.id);
  assert.equal(byEvent("poll.closed")[0]?.actorId, owner.id);
  assert.equal(JSON.stringify(lines).includes("Secret question text"), false);
  assert.equal(JSON.stringify(lines).includes("Option A"), false);
});
