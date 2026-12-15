/**
 * Agent runtime (`FR-50`, `FR-51`): queue triggers, one reply per mention, tool
 * caps and conversation scoping, the daily budget, and failure/timeout paths.
 * All provider calls go through a scripted fake; nothing here touches a network.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createAgentService, type AgentView } from "../../src/server/agents/service.js";
import { createAgentRunner } from "../../src/server/agents/runner.js";
import type { ChatProvider, ChatRequest, ChatResult } from "../../src/server/agents/provider.js";
import { createConversationService } from "../../src/server/conversations/service.js";
import { createMessageService } from "../../src/server/messages/service.js";
import { createSearchService } from "../../src/server/search/service.js";
import {
  api,
  makeHarness,
  seedUser,
  type Harness,
} from "./helpers.js";

interface FakeCall {
  request: ChatRequest;
}

interface Scripted {
  provider: ChatProvider;
  calls: FakeCall[];
}

function script(responses: ChatResult[]): Scripted {
  const calls: FakeCall[] = [];
  let index = 0;
  return {
    calls,
    provider: {
      async complete(request: ChatRequest): Promise<ChatResult> {
        calls.push({ request });
        const response = responses[index] ?? reply("fallback");
        index += 1;
        return response;
      },
    },
  };
}

function reply(content: string, extra: Partial<ChatResult> = {}): ChatResult {
  return {
    content,
    toolCalls: [],
    inputTokens: 10,
    outputTokens: 5,
    costMicros: 100,
    ...extra,
  };
}

function runtime(
  h: Harness,
  provider: ChatProvider,
  options: { budgetMicros?: number } = {},
) {
  const conversations = createConversationService({ db: h.db, hub: h.hub });
  const messages = createMessageService({ db: h.db, hub: h.hub, conversations });
  const search = createSearchService({ db: h.db, conversations });
  const warnings: Record<string, unknown>[] = [];
  const runner = createAgentRunner({
    db: h.db,
    messages,
    search,
    provider,
    readToken: () => null,
    fetch: async () => new Response("{}", { status: 200 }),
    ...(options.budgetMicros === undefined ? {} : { budgetMicros: options.budgetMicros }),
    logger: { warn: (entry) => warnings.push(entry) },
  });
  return { conversations, messages, search, runner, warnings };
}

async function createAgent(
  h: Harness,
  overrides: {
    handle?: string;
    tools?: string[];
    maxToolCalls?: number;
    timeoutMs?: number;
    contextLimit?: number;
  } = {},
): Promise<AgentView> {
  const service = createAgentService({ db: h.db, hub: h.hub });
  return service.create({
    handle: overrides.handle ?? "agenta",
    provider: "huggingface",
    model: "deepseek-ai/DeepSeek-V4.1-Flash-1017",
    systemPrompt: "You are a test agent.",
    ...(overrides.tools === undefined ? {} : { tools: overrides.tools }),
    ...(overrides.maxToolCalls === undefined ? {} : { maxToolCalls: overrides.maxToolCalls }),
    ...(overrides.timeoutMs === undefined ? {} : { timeoutMs: overrides.timeoutMs }),
    ...(overrides.contextLimit === undefined ? {} : { contextLimit: overrides.contextLimit }),
  });
}

function runCount(h: Harness, status?: string): number {
  const row =
    status === undefined
      ? h.db.get<{ count: number }>(`SELECT COUNT(*) AS count FROM agent_runs`)
      : h.db.get<{ count: number }>(
          `SELECT COUNT(*) AS count FROM agent_runs WHERE status = ?`,
          status,
        );
  return row?.count ?? 0;
}

function agentReplies(h: Harness, conversationId: number, agentId: number): string[] {
  return h.db
    .all<{ body: string }>(
      `SELECT body FROM messages WHERE conversation_id = ? AND author_id = ? ORDER BY id`,
      conversationId,
      agentId,
    )
    .map((row) => row.body);
}

test("one reply per mention, even when the handle appears twice", async (t) => {
  const h = await makeHarness();
  t.after(() => h.close());
  const owner = seedUser(h, { handle: "owner" });
  const agent = await createAgent(h);
  const fake = script([reply("ack")]);
  const { conversations, messages, runner } = runtime(h, fake.provider);
  const group = conversations.createGroup(owner.id, { name: "Room", memberIds: [agent.id] });

  messages.send(owner.id, group.id, { body: "ping @agenta, and again @agenta" });
  assert.equal(runCount(h, "pending"), 1, "the unique constraint keeps one run");

  await runner.tick();
  assert.equal(fake.calls.length, 1);
  assert.equal(runCount(h, "done"), 1);
  const sent = agentReplies(h, group.id, agent.id);
  assert.deepEqual(sent, ["ack"]);
  const run = h.db.get<{ tool_calls: number; input_tokens: number; output_tokens: number; cost_micros: number; finished_at: number | null }>(
    `SELECT tool_calls, input_tokens, output_tokens, cost_micros, finished_at FROM agent_runs`,
  );
  assert.deepEqual(
    { ...run, finished_at: run?.finished_at === null ? null : "set" },
    { tool_calls: 0, input_tokens: 10, output_tokens: 5, cost_micros: 100, finished_at: "set" },
  );
});

test("a mentioned agent that is not a member is ignored", async (t) => {
  const h = await makeHarness();
  t.after(() => h.close());
  const owner = seedUser(h, { handle: "owner" });
  const agent = await createAgent(h, { handle: "outsiderbot" });
  const { conversations, messages } = runtime(h, script([reply("nope")]).provider);
  const group = conversations.createGroup(owner.id, { name: "Room", memberIds: [] });

  messages.send(owner.id, group.id, { body: "hello @outsiderbot" });
  assert.equal(runCount(h), 0);
  assert.equal(agent.id > 0, true);
});

test("an agent-authored message never triggers another agent", async (t) => {
  const h = await makeHarness();
  t.after(() => h.close());
  const owner = seedUser(h, { handle: "owner" });
  const agentA = await createAgent(h, { handle: "agenta" });
  const agentB = await createAgent(h, { handle: "agentb" });
  const fake = script([reply("ping @agentb")]);
  const { conversations, messages, runner } = runtime(h, fake.provider);
  const group = conversations.createGroup(owner.id, {
    name: "Room",
    memberIds: [agentA.id, agentB.id],
  });

  messages.send(agentA.id, group.id, { body: "hello @agentb" });
  assert.equal(runCount(h), 0, "an agent author enqueues nothing");

  messages.send(owner.id, group.id, { body: "start @agenta" });
  assert.equal(runCount(h, "pending"), 1);
  await runner.tick();
  assert.equal(runCount(h, "done"), 1);
  assert.equal(runCount(h, "pending"), 0, "the reply's @agentb mention triggered nothing");
});

test("tool calls are capped and unknown tool names never reach the model", async (t) => {
  const h = await makeHarness();
  t.after(() => h.close());
  const owner = seedUser(h, { handle: "owner" });
  const agent = await createAgent(h, {
    tools: ["read_conversation", "evil_tool"],
    maxToolCalls: 1,
  });
  const fake = script([
    {
      ...reply("", {
        toolCalls: [
          { id: "call-1", name: "read_conversation", arguments: JSON.stringify({ limit: 5 }) },
          { id: "call-2", name: "read_conversation", arguments: JSON.stringify({ limit: 5 }) },
        ],
      }),
    },
    reply("done"),
  ]);
  const { conversations, messages, runner } = runtime(h, fake.provider);
  const group = conversations.createGroup(owner.id, { name: "Room", memberIds: [agent.id] });
  messages.send(owner.id, group.id, { body: "look at this @agenta" });

  await runner.tick();
  assert.equal(fake.calls[0]?.request.tools.length, 1, "evil_tool is dropped");
  assert.equal(
    fake.calls[0]?.request.tools[0]?.function.name,
    "read_conversation",
  );
  const second = fake.calls[1]?.request.messages ?? [];
  const toolMessages = second.filter((message) => message.role === "tool");
  assert.equal(toolMessages.length, 2);
  const capped = toolMessages.find((message) => message.content.includes("cap reached"));
  assert.ok(capped, "the second call is refused by the cap");
  const executed = toolMessages.find((message) => message.content.includes("messages"));
  assert.ok(executed, "the first call ran");
  const run = h.db.get<{ tool_calls: number }>(`SELECT tool_calls FROM agent_runs`);
  assert.equal(run?.tool_calls, 1);
});

test("read and search are scoped to the invoking conversation", async (t) => {
  const h = await makeHarness();
  t.after(() => h.close());
  const owner = seedUser(h, { handle: "owner" });
  const agent = await createAgent(h, { tools: ["read_conversation", "search_conversation"], maxToolCalls: 3 });
  const fake = script([
    {
      ...reply("", {
        toolCalls: [
          { id: "read", name: "read_conversation", arguments: JSON.stringify({ limit: 20 }) },
          { id: "search", name: "search_conversation", arguments: JSON.stringify({ terms: ["needle"] }) },
          { id: "leak", name: "search_conversation", arguments: JSON.stringify({ terms: ["secret-other"] }) },
        ],
      }),
    },
    reply("done"),
  ]);
  const { conversations, messages, runner } = runtime(h, fake.provider);
  const room = conversations.createGroup(owner.id, { name: "Room", memberIds: [agent.id] });
  const other = conversations.createGroup(owner.id, { name: "Other", memberIds: [] });
  messages.send(owner.id, other.id, { body: "secret-other content" });
  messages.send(owner.id, room.id, { body: "hello needle @agenta" });

  await runner.tick();
  const toolMessages = new Map(
    (fake.calls[1]?.request.messages ?? [])
      .filter((message) => message.role === "tool")
      .map((message) => [message.tool_call_id, message.content]),
  );
  const read = toolMessages.get("read") ?? "";
  assert.match(read, /hello needle/);
  assert.doesNotMatch(read, /secret-other/);
  const search = toolMessages.get("search") ?? "";
  assert.match(search, /needle/);
  const leak = toolMessages.get("leak") ?? "";
  assert.match(leak, /"results":\[\]/);
});

test("the daily budget refuses a run, posts nothing and logs", async (t) => {
  const h = await makeHarness();
  t.after(() => h.close());
  const owner = seedUser(h, { handle: "owner" });
  const agent = await createAgent(h);
  const fake = script([reply("never")]);
  const { conversations, messages, runner, warnings } = runtime(h, fake.provider, {
    budgetMicros: 0,
  });
  const group = conversations.createGroup(owner.id, { name: "Room", memberIds: [agent.id] });
  messages.send(owner.id, group.id, { body: "@agenta hello" });

  await runner.tick();
  const run = h.db.get<{ status: string; error: string | null }>(
    `SELECT status, error FROM agent_runs`,
  );
  assert.equal(run?.status, "failed");
  assert.equal(run?.error, "budget_exhausted");
  assert.equal(fake.calls.length, 0);
  assert.equal(agentReplies(h, group.id, agent.id).length, 0);
  assert.deepEqual(
    warnings.map((entry) => entry.event),
    ["agent.run_started", "budget.exhausted", "agent.run_failed"],
  );
});

test("a timeout marks the run failed and posts nothing", async (t) => {
  const h = await makeHarness();
  t.after(() => h.close());
  const owner = seedUser(h, { handle: "owner" });
  const agent = await createAgent(h, { timeoutMs: 5 });
  const provider: ChatProvider = {
    complete(): Promise<ChatResult> {
      return new Promise<ChatResult>(() => {
        // Never settles; the runner's deadline must win.
      });
    },
  };
  const { conversations, messages, runner } = runtime(h, provider);
  const group = conversations.createGroup(owner.id, { name: "Room", memberIds: [agent.id] });
  messages.send(owner.id, group.id, { body: "@agenta hello" });

  await runner.tick();
  const run = h.db.get<{ status: string; error: string | null }>(
    `SELECT status, error FROM agent_runs`,
  );
  assert.equal(run?.status, "failed");
  assert.equal(run?.error, "timeout");
  assert.equal(agentReplies(h, group.id, agent.id).length, 0);
});

test("the admin run list shows the console fields and is admin-only", async (t) => {
  const h = await makeHarness();
  t.after(() => h.close());
  const owner = seedUser(h, { handle: "owner" });
  const admin = seedUser(h, { handle: "admin", isAdmin: true });
  const agent = await createAgent(h);
  const fake = script([reply("ack")]);
  const { conversations, messages, runner } = runtime(h, fake.provider);
  const group = conversations.createGroup(owner.id, { name: "Console", memberIds: [agent.id] });
  messages.send(owner.id, group.id, { body: "@agenta status?" });
  await runner.tick();

  const listed = await api(h, admin, "GET", "/api/admin/agent-runs?limit=10");
  assert.equal(listed.statusCode, 200);
  const runs = listed.json<{
    runs: {
      status: string;
      agent: { handle: string };
      conversation: { id: number; name: string | null };
      inputTokens: number;
      outputTokens: number;
      costMicros: number;
      startedAt: number;
      finishedAt: number | null;
    }[];
  }>().runs;
  assert.equal(runs.length, 1);
  assert.equal(runs[0]?.status, "done");
  assert.equal(runs[0]?.agent.handle, "agenta");
  assert.equal(runs[0]?.conversation.id, group.id);
  assert.equal(runs[0]?.conversation.name, "Console");
  assert.equal(runs[0]?.inputTokens, 10);
  assert.equal(runs[0]?.outputTokens, 5);
  assert.equal(runs[0]?.costMicros, 100);
  assert.equal(typeof runs[0]?.finishedAt, "number");

  const plain = seedUser(h, { handle: "plain" });
  const denied = await api(h, plain, "GET", "/api/admin/agent-runs");
  assert.equal(denied.statusCode, 403);
});

test("the runner claims one pending run at a time", async (t) => {
  const h = await makeHarness();
  t.after(() => h.close());
  const owner = seedUser(h, { handle: "owner" });
  const agent = await createAgent(h);
  const fake = script([reply("one"), reply("two")]);
  const { conversations, messages, runner } = runtime(h, fake.provider);
  const group = conversations.createGroup(owner.id, { name: "Room", memberIds: [agent.id] });

  messages.send(owner.id, group.id, { body: "first @agenta" });
  const second = messages.send(owner.id, group.id, { body: "second @agenta" });
  assert.equal(runCount(h, "pending"), 2);

  await runner.tick();
  assert.equal(runCount(h, "done"), 1);
  assert.equal(runCount(h, "pending"), 1);
  assert.equal(agentReplies(h, group.id, agent.id).length, 1);
  assert.equal(second.authorId, owner.id);

  await runner.tick();
  assert.equal(runCount(h, "done"), 2);
  assert.equal(agentReplies(h, group.id, agent.id).length, 2);
});
