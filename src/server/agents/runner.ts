/**
 * The in-process agent runner (`FR-50`, `NFR-13`).
 *
 * One loop, one run at a time. A run is claimed with a single
 * `UPDATE ... RETURNING`, so a second process can never take the same row. Each
 * run gets the agent's last `contextLimit` messages (declared transcripts
 * included), may call the configured tools up to `maxToolCalls`, and posts
 * exactly one reply through the ordinary message send path (membership checks,
 * FTS, broadcast, and no agent-triggering from an agent author).
 *
 * Budget: the sum of today's `cost_micros` (UTC day) is checked before the
 * provider call; at or over `budgetMicros` the run fails as
 * `budget_exhausted` and nothing is posted. Timeout covers provider and tools;
 * any failure marks the run failed and posts nothing.
 */
import type { ProviderName } from "../../shared/types.js";
import type { Db } from "../db.js";
import type { MessageService, MessageView } from "../messages/service.js";
import type { SearchService } from "../search/service.js";
import type { ChatMessage, ChatProvider, FetchLike } from "./provider.js";
import type { AgentRunRow } from "./queue.js";
import { executeTool, toolSchemasFor, type ToolContext } from "./tools.js";
import { emitEvent, type EventLogger } from "../observability/events.js";

const DAY_MS = 86_400_000;
const DEFAULT_CONTEXT_LIMIT = 20;
const DEFAULT_TIMEOUT_MS = 60_000;
const DEFAULT_MAX_OUTPUT_TOKENS = 800;
const DEFAULT_BUDGET_MICROS = 5_000_000;
const DEFAULT_POLL_MS = 1000;

export interface AgentRunnerOptions {
  db: Db;
  messages: MessageService;
  search: SearchService;
  provider: ChatProvider;
  readToken(provider: ProviderName): string | null;
  fetch: FetchLike;
  budgetMicros?: number;
  pollMs?: number;
  now?: () => number;
  logger?: EventLogger;
}

export interface AgentRunner {
  /** Claims and processes at most one pending run; returns when it settles. */
  tick(): Promise<void>;
  start(): void;
  stop(): void;
}

interface AgentConfigRow {
  id: number;
  kind: string;
  is_active: number;
  handle: string;
  provider: ProviderName;
  model: string;
  system_prompt: string;
  context_limit: number;
  timeout_ms: number;
  max_tool_calls: number;
  max_output_tokens: number;
  tools: string;
  enabled: number;
}

function parseTools(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((value): value is string => typeof value === "string")
      : [];
  } catch {
    return [];
  }
}

function failureMessage(error: unknown): string {
  if (error instanceof Error && error.message !== "") return error.message.slice(0, 500);
  return "agent_run_failed";
}

/** Rejects when `signal` aborts even if the underlying promise ignores it. */
function withDeadline<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  // `Promise.withResolvers` needs the ES2024 lib; the project targets ES2023.
  return new Promise<T>((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error("timeout"));
      return;
    }
    const onAbort = (): void => reject(new Error("timeout"));
    signal.addEventListener("abort", onAbort, { once: true });
    work.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

/** One message as the model sees it: body plus declared transcript text. */
function renderMessage(message: MessageView): string {
  const parts: string[] = [];
  if (message.body.trim() !== "") parts.push(message.body.trim());
  for (const attachment of message.attachments) {
    if (attachment.kind === "voice") {
      const text = attachment.transcription?.text;
      if (typeof text === "string" && text !== "") parts.push(`[voice transcript] ${text}`);
      else parts.push("[voice note]");
    } else {
      parts.push(`[${attachment.kind}]`);
    }
  }
  return parts.join("\n");
}

export function createAgentRunner(options: AgentRunnerOptions): AgentRunner {
  const { db, messages, search, provider } = options;
  const clock = options.now ?? Date.now;
  const budgetMicros = options.budgetMicros ?? DEFAULT_BUDGET_MICROS;
  const pollMs = options.pollMs ?? DEFAULT_POLL_MS;

  function claimRun(): AgentRunRow | null {
    const row = db.get<AgentRunRow>(
      `UPDATE agent_runs
          SET status = 'running', started_at = ?
        WHERE id = (
          SELECT id FROM agent_runs WHERE status = 'pending' ORDER BY id LIMIT 1
        )
        RETURNING id, agent_user_id, conversation_id, trigger_message_id, invoked_by,
                  status, tool_calls, input_tokens, output_tokens, cost_micros, error,
                  started_at, finished_at`,
      clock(),
    );
    return row ?? null;
  }

  function loadAgent(agentId: number): AgentConfigRow | undefined {
    return db.get<AgentConfigRow>(
      `SELECT u.id, u.kind, u.is_active, u.handle,
              c.provider, c.model, c.system_prompt, c.context_limit, c.timeout_ms,
              c.max_tool_calls, c.max_output_tokens, c.tools, c.enabled
         FROM users u
         JOIN agent_configs c ON c.user_id = u.id
        WHERE u.id = ?`,
      agentId,
    );
  }

  function isMember(conversationId: number, userId: number): boolean {
    return (
      db.get<{ ok: number }>(
        `SELECT 1 AS ok FROM conversation_members
          WHERE conversation_id = ? AND user_id = ?`,
        conversationId,
        userId,
      ) !== undefined
    );
  }

  function spentToday(at: number): number {
    const dayStart = Math.floor(at / DAY_MS) * DAY_MS;
    return (
      db.get<{ total: number | null }>(
        `SELECT SUM(cost_micros) AS total
           FROM agent_runs
          WHERE started_at >= ? AND started_at < ?`,
        dayStart,
        dayStart + DAY_MS,
      )?.total ?? 0
    );
  }

  function finish(
    runId: number,
    patch: {
      toolCalls: number;
      inputTokens: number;
      outputTokens: number;
      costMicros: number;
    },
  ): void {
    db.run(
      `UPDATE agent_runs
          SET status = 'done', tool_calls = ?, input_tokens = ?, output_tokens = ?,
              cost_micros = ?, finished_at = ?
        WHERE id = ?`,
      patch.toolCalls,
      patch.inputTokens,
      patch.outputTokens,
      patch.costMicros,
      clock(),
      runId,
    );
  }

  function fail(runId: number, error: string): void {
    db.run(
      `UPDATE agent_runs SET status = 'failed', error = ?, finished_at = ? WHERE id = ?`,
      error,
      clock(),
      runId,
    );
  }

  function buildTurns(agentId: number, conversationId: number, limit: number): ChatMessage[] {
    const page = messages.page(agentId, conversationId, { limit: Math.max(1, limit) });
    const authorIds = [...new Set(page.messages.map((message) => message.authorId))];
    const handles = new Map<number, string>();
    if (authorIds.length > 0) {
      const ph = authorIds.map(() => "?").join(",");
      for (const row of db.all<{ id: number; handle: string }>(
        `SELECT id, handle FROM users WHERE id IN (${ph})`,
        ...authorIds,
      )) {
        handles.set(row.id, row.handle);
      }
    }

    const turns: ChatMessage[] = [];
    for (const message of [...page.messages].reverse()) {
      const text = renderMessage(message);
      if (text === "") continue;
      if (message.authorId === agentId) {
        turns.push({ role: "assistant", content: text });
      } else {
        const author = handles.get(message.authorId) ?? "user";
        turns.push({ role: "user", content: `${author}: ${text}` });
      }
    }
    return turns;
  }

  interface Generated {
    content: string | null;
    toolCalls: number;
    inputTokens: number;
    outputTokens: number;
    costMicros: number;
  }

  async function generate(agent: AgentConfigRow, run: AgentRunRow): Promise<Generated> {
    const timeoutMs = Math.max(1, agent.timeout_ms || DEFAULT_TIMEOUT_MS);
    const maxCalls = Math.max(0, agent.max_tool_calls);
    const maxOutputTokens = Math.max(1, agent.max_output_tokens || DEFAULT_MAX_OUTPUT_TOKENS);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const context = buildTurns(
        agent.id,
        run.conversation_id,
        agent.context_limit || DEFAULT_CONTEXT_LIMIT,
      );
      const turns: ChatMessage[] = [
        { role: "system", content: agent.system_prompt },
        ...context,
      ];
      if (context.length === 0) throw new Error("no_context");

      const schemas = toolSchemasFor(parseTools(agent.tools));
      const toolContext: ToolContext = {
        db,
        messages,
        search,
        agentId: agent.id,
        conversationId: run.conversation_id,
        readToken: options.readToken,
        fetch: options.fetch,
        signal: controller.signal,
      };

      let toolCalls = 0;
      let inputTokens = 0;
      let outputTokens = 0;
      let costMicros = 0;
      let steps = 0;

      while (true) {
        steps += 1;
        if (steps > maxCalls + 3) throw new Error("tool_loop");
        const result = await withDeadline(
          provider.complete({
            provider: agent.provider,
            model: agent.model,
            messages: turns,
            tools: schemas,
            maxOutputTokens,
            signal: controller.signal,
          }),
          controller.signal,
        );
        inputTokens += result.inputTokens;
        outputTokens += result.outputTokens;
        costMicros += result.costMicros;

        if (result.toolCalls.length === 0) {
          return { content: result.content, toolCalls, inputTokens, outputTokens, costMicros };
        }

        turns.push({
          role: "assistant",
          content: result.content ?? "",
          tool_calls: result.toolCalls.map((call) => ({
            id: call.id,
            type: "function",
            function: { name: call.name, arguments: call.arguments },
          })),
        });

        for (const call of result.toolCalls) {
          if (toolCalls >= maxCalls) {
            turns.push({
              role: "tool",
              tool_call_id: call.id,
              content: JSON.stringify({ error: "tool call cap reached" }),
            });
            continue;
          }
          toolCalls += 1;
          let content: string;
          try {
            content = await withDeadline(
              executeTool(call.name, call.arguments, toolContext),
              controller.signal,
            );
          } catch (error) {
            content = JSON.stringify({ error: failureMessage(error) });
          }
          turns.push({ role: "tool", tool_call_id: call.id, content });
        }
      }
    } finally {
      clearTimeout(timer);
    }
  }

  async function processRun(run: AgentRunRow): Promise<void> {
    const agent = loadAgent(run.agent_user_id);
    if (
      agent === undefined ||
      agent.kind !== "agent" ||
      agent.is_active !== 1 ||
      agent.enabled !== 1 ||
      !isMember(run.conversation_id, agent.id)
    ) {
      fail(run.id, "agent_unavailable");
      emitEvent(
        options.logger,
        "agent.run_failed",
        {
          runId: run.id,
          agentId: run.agent_user_id,
          conversationId: run.conversation_id,
          error: "agent_unavailable",
        },
        "warn",
      );
      return;
    }

    emitEvent(options.logger, "agent.run_started", {
      runId: run.id,
      agentId: agent.id,
      conversationId: run.conversation_id,
      provider: agent.provider,
      model: agent.model,
    });

    const spent = spentToday(clock());
    if (spent >= budgetMicros) {
      fail(run.id, "budget_exhausted");
      emitEvent(
        options.logger,
        "budget.exhausted",
        { runId: run.id, agentId: agent.id, spentMicros: spent, budgetMicros },
        "warn",
      );
      emitEvent(
        options.logger,
        "agent.run_failed",
        {
          runId: run.id,
          agentId: agent.id,
          conversationId: run.conversation_id,
          error: "budget_exhausted",
        },
        "warn",
      );
      return;
    }

    try {
      const generated = await generate(agent, run);
      const content = generated.content?.trim() ?? "";
      if (content === "") {
        fail(run.id, "empty_reply");
        emitEvent(
          options.logger,
          "agent.run_failed",
          {
            runId: run.id,
            agentId: agent.id,
            conversationId: run.conversation_id,
            error: "empty_reply",
          },
          "warn",
        );
        return;
      }
      // Exactly one message per run, authored by the agent. The send path sees
      // an agent author and enqueues nothing further.
      messages.send(agent.id, run.conversation_id, { body: content });
      finish(run.id, generated);
      emitEvent(options.logger, "agent.run_done", {
        runId: run.id,
        agentId: agent.id,
        conversationId: run.conversation_id,
        inputTokens: generated.inputTokens,
        outputTokens: generated.outputTokens,
        costMicros: generated.costMicros,
        toolCalls: generated.toolCalls,
      });
    } catch (error) {
      const message = failureMessage(error);
      fail(run.id, message);
      emitEvent(
        options.logger,
        "agent.run_failed",
        {
          runId: run.id,
          agentId: agent.id,
          conversationId: run.conversation_id,
          error: message,
        },
        "warn",
      );
    }
  }

  let interval: NodeJS.Timeout | null = null;
  let busy = false;

  async function tick(): Promise<void> {
    if (busy) return;
    busy = true;
    try {
      const run = claimRun();
      if (run !== null) await processRun(run);
    } finally {
      busy = false;
    }
  }

  return {
    tick,
    start(): void {
      if (interval !== null) return;
      void tick();
      interval = setInterval(() => {
        void tick();
      }, pollMs);
      interval.unref();
    },
    stop(): void {
      if (interval !== null) {
        clearInterval(interval);
        interval = null;
      }
    },
  };
}
