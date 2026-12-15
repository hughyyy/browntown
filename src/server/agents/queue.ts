/**
 * The agent run queue (`FR-50`): enqueue on a resolved mention, list for the
 * admin console.
 *
 * Enqueue is called inside the message send transaction, so a run only becomes
 * visible once the message commits. Eligibility is decided here, once:
 * the author must not be an agent (no chains), the mentioned user must be an
 * active agent with `enabled = 1`, and it must already hold a membership row in
 * that conversation (provisioning is an admin act; a mention does not add one).
 * The UNIQUE(trigger_message_id, agent_user_id) constraint makes the insert
 * idempotent.
 */
import type { Db } from "../db.js";

export type AgentRunStatus = "pending" | "running" | "done" | "failed";

export interface AgentRunRow {
  id: number;
  agent_user_id: number;
  conversation_id: number;
  trigger_message_id: number;
  invoked_by: number;
  status: AgentRunStatus;
  tool_calls: number;
  input_tokens: number;
  output_tokens: number;
  cost_micros: number;
  error: string | null;
  started_at: number;
  finished_at: number | null;
}

export interface EnqueueAgentRunsInput {
  messageId: number;
  conversationId: number;
  authorId: number;
  mentionedUserIds: number[];
  at: number;
}

/** One run that became visible with the message; ids for the event log. */
export interface EnqueuedRun {
  runId: number;
  agentId: number;
}

/** Inserts one pending run per eligible agent; returns the new rows. */
export function enqueueAgentRuns(db: Db, input: EnqueueAgentRunsInput): EnqueuedRun[] {
  const author = db.get<{ kind: string }>(`SELECT kind FROM users WHERE id = ?`, input.authorId);
  // An agent's own message never triggers another run (`D-42`: no chains).
  if (author?.kind === "agent") return [];

  const mentioned = [...new Set(input.mentionedUserIds)];
  if (mentioned.length === 0) return [];
  const ph = mentioned.map(() => "?").join(",");
  const eligible = db.all<{ id: number }>(
    `SELECT u.id
       FROM users u
       JOIN agent_configs c ON c.user_id = u.id
       JOIN conversation_members cm
         ON cm.conversation_id = ? AND cm.user_id = u.id
      WHERE u.id IN (${ph})
        AND u.kind = 'agent'
        AND u.is_active = 1
        AND c.enabled = 1`,
    input.conversationId,
    ...mentioned,
  );

  const runs: EnqueuedRun[] = [];
  for (const row of eligible) {
    const inserted = db.run(
      `INSERT OR IGNORE INTO agent_runs
         (agent_user_id, conversation_id, trigger_message_id, invoked_by, status, started_at)
       VALUES (?, ?, ?, ?, 'pending', ?)`,
      row.id,
      input.conversationId,
      input.messageId,
      input.authorId,
      input.at,
    );
    if (inserted.changes === 1) {
      runs.push({ runId: Number(inserted.lastInsertRowid), agentId: row.id });
    }
  }
  return runs;
}

export interface AdminAgentRunView {
  id: number;
  agent: { id: number; handle: string };
  conversation: { id: number; kind: string; name: string | null };
  status: AgentRunStatus;
  toolCalls: number;
  inputTokens: number;
  outputTokens: number;
  costMicros: number;
  error: string | null;
  startedAt: number;
  finishedAt: number | null;
}

interface AdminRunRow {
  id: number;
  status: AgentRunStatus;
  tool_calls: number;
  input_tokens: number;
  output_tokens: number;
  cost_micros: number;
  error: string | null;
  started_at: number;
  finished_at: number | null;
  agent_user_id: number;
  agent_handle: string;
  conversation_id: number;
  conversation_kind: string;
  conversation_name: string | null;
}

/** Newest first; the admin console's only view of the queue (`FR-52`). */
export function listAgentRuns(db: Db, limit: number): AdminAgentRunView[] {
  return db
    .all<AdminRunRow>(
      `SELECT r.id, r.status, r.tool_calls, r.input_tokens, r.output_tokens,
              r.cost_micros, r.error, r.started_at, r.finished_at,
              r.agent_user_id, u.handle AS agent_handle,
              r.conversation_id, c.kind AS conversation_kind, c.name AS conversation_name
         FROM agent_runs r
         JOIN users u ON u.id = r.agent_user_id
         JOIN conversations c ON c.id = r.conversation_id
        ORDER BY r.id DESC
        LIMIT ?`,
      limit,
    )
    .map((row) => ({
      id: row.id,
      agent: { id: row.agent_user_id, handle: row.agent_handle },
      conversation: {
        id: row.conversation_id,
        kind: row.conversation_kind,
        name: row.conversation_name,
      },
      status: row.status,
      toolCalls: row.tool_calls,
      inputTokens: row.input_tokens,
      outputTokens: row.output_tokens,
      costMicros: row.cost_micros,
      error: row.error,
      startedAt: row.started_at,
      finishedAt: row.finished_at,
    }));
}
