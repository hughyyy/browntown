/**
 * Polls in groups (`FR-53`, `FR-54`, `D-57`, `NFR-17`, `NFR-18`).
 *
 * Every read and write starts with the same membership check: polls exist only
 * in groups, and a conversation the caller may not read answers 404 rather than
 * confirming it exists (`D-30`). Creation charges `poll_create_cost` through
 * `spend()` inside the same transaction as the poll and its options, so a
 * refused spend leaves no poll behind and a poll is never free.
 */
import type { EventLogger } from "../observability/events.js";
import { AppError } from "../errors.js";
import { emitEvent } from "../observability/events.js";
import type { Hub } from "../realtime/hub.js";
import { governanceSetting, spend } from "../tokens/ledger.js";
import type { Db } from "../db.js";
import type {
  ConversationKind,
  MembershipRole,
  PollChoice,
  PollKind,
  PollOptionView,
  PollView,
} from "../../shared/types.js";

interface PollRow {
  id: number;
  conversation_id: number;
  created_by: number;
  kind: PollKind;
  choice: PollChoice;
  question: string;
  closes_at: number;
  closed_at: number | null;
  created_at: number;
}

interface GroupContext {
  conversationId: number;
  role: MembershipRole;
  isAdmin: boolean;
}

const DEFAULT_DURATION_HOURS = 24;
const MAX_DURATION_HOURS = 7 * 24;
const MAX_QUESTION_CHARS = 200;
const MAX_OPTION_CHARS = 80;
const MIN_FIXED_OPTIONS = 2;
const MAX_FIXED_OPTIONS = 10;

function notFound(): AppError {
  return new AppError("not_found", "Not found", 404);
}

function validation(message: string): AppError {
  return new AppError("validation", message, 400);
}

function pollClosed(): AppError {
  return new AppError("poll_closed", "This poll is closed", 409);
}

function charLength(value: string): number {
  return Array.from(value).length;
}

function cleanQuestion(value: unknown): string {
  if (typeof value !== "string") throw validation("Question is required");
  const trimmed = value.trim();
  if (charLength(trimmed) < 1 || charLength(trimmed) > MAX_QUESTION_CHARS) {
    throw validation(`Question must be 1–${MAX_QUESTION_CHARS} characters`);
  }
  return trimmed;
}

function cleanLabel(value: unknown): string {
  if (typeof value !== "string") throw validation("Option label is required");
  const trimmed = value.trim();
  if (charLength(trimmed) < 1 || charLength(trimmed) > MAX_OPTION_CHARS) {
    throw validation(`Option label must be 1–${MAX_OPTION_CHARS} characters`);
  }
  return trimmed;
}

function readDuration(value: unknown): number {
  if (value === undefined) return DEFAULT_DURATION_HOURS;
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw validation("durationHours must be a positive number");
  }
  if (value > MAX_DURATION_HOURS) {
    throw validation(`durationHours must be at most ${MAX_DURATION_HOURS}`);
  }
  return value;
}

interface CleanOption {
  label: string;
}

function cleanOptions(
  kind: PollKind,
  raw: unknown,
): CleanOption[] {
  if (kind === "yes_no") {
    if (raw !== undefined && raw !== null) {
      if (!Array.isArray(raw)) throw validation("options must be an array");
      if (raw.length > 0) throw validation("A yes/no poll has fixed Yes/No options");
    }
    return [{ label: "Yes" }, { label: "No" }];
  }

  if (raw !== undefined && !Array.isArray(raw)) throw validation("options must be an array");
  const values = (raw ?? []) as unknown[];
  if (kind === "fixed") {
    if (values.length < MIN_FIXED_OPTIONS || values.length > MAX_FIXED_OPTIONS) {
      throw validation(
        `A fixed poll needs ${MIN_FIXED_OPTIONS}–${MAX_FIXED_OPTIONS} options`,
      );
    }
  }
  if (kind === "open" && values.length > 0) {
    // Open polls may start from member-addable options; the same label rules apply.
    if (values.length > MAX_FIXED_OPTIONS * 5) throw validation("Too many initial options");
  }

  const options = values.map((value) => ({ label: cleanLabel(value) }));
  const seen = new Set<string>();
  for (const option of options) {
    const key = option.label.toLowerCase();
    if (seen.has(key)) throw validation("Option labels must be unique");
    seen.add(key);
  }
  return options;
}

/**
 * Resolves a poll's conversation to a group membership context. Non-members of
 * a group get 404; readable non-group conversations answer `not_group` 400.
 */
function assertGroupAccess(db: Db, conversationId: number, userId: number): GroupContext {
  const conversation = db.get<{ kind: ConversationKind }>(
    `SELECT kind FROM conversations WHERE id = ?`,
    conversationId,
  );
  if (conversation === undefined) throw notFound();

  const user = db.get<{ is_admin: number }>(
    `SELECT is_admin FROM users WHERE id = ? AND is_active = 1`,
    userId,
  );

  if (conversation.kind !== "group") {
    if (conversation.kind === "channel" && user !== undefined) {
      throw new AppError("not_group", "Polls are only available in groups", 400);
    }
    const member = db.get<{ ok: number }>(
      `SELECT 1 AS ok FROM conversation_members WHERE conversation_id = ? AND user_id = ?`,
      conversationId,
      userId,
    );
    if (user === undefined || member === undefined) throw notFound();
    throw new AppError("not_group", "Polls are only available in groups", 400);
  }

  if (user === undefined) throw notFound();
  const member = db.get<{ role: MembershipRole }>(
    `SELECT role FROM conversation_members WHERE conversation_id = ? AND user_id = ?`,
    conversationId,
    userId,
  );
  if (member === undefined) throw notFound();
  return { conversationId, role: member.role, isAdmin: user.is_admin === 1 };
}

function loadPoll(db: Db, pollId: number): PollRow {
  const row = db.get<PollRow>(
    `SELECT id, conversation_id, created_by, kind, choice, question, closes_at, closed_at, created_at
       FROM polls
      WHERE id = ?`,
    pollId,
  );
  if (row === undefined) throw notFound();
  return row;
}

function isExpired(poll: PollRow, now: number): boolean {
  return poll.closed_at !== null || now >= poll.closes_at;
}

function buildPollView(db: Db, viewerId: number, pollId: number): PollView {
  const poll = loadPoll(db, pollId);
  const optionRows = db.all<{ id: number; label: string; added_by: number | null }>(
    `SELECT id, label, added_by FROM poll_options WHERE poll_id = ? ORDER BY id`,
    pollId,
  );
  const voteRows = db.all<{ option_id: number; user_id: number }>(
    `SELECT option_id, user_id FROM poll_votes WHERE poll_id = ? ORDER BY option_id, user_id`,
    pollId,
  );

  const votersByOption = new Map<number, number[]>();
  for (const vote of voteRows) {
    const voters = votersByOption.get(vote.option_id);
    if (voters === undefined) votersByOption.set(vote.option_id, [vote.user_id]);
    else voters.push(vote.user_id);
  }

  const options: PollOptionView[] = optionRows.map((row) => {
    const voters = votersByOption.get(row.id) ?? [];
    return {
      id: row.id,
      label: row.label,
      addedBy: row.added_by,
      votes: voters.length,
      voters,
    };
  });

  const myVotes = options.filter((option) => option.voters.includes(viewerId)).map((option) => option.id);

  return {
    id: poll.id,
    conversationId: poll.conversation_id,
    createdBy: poll.created_by,
    kind: poll.kind,
    choice: poll.choice,
    question: poll.question,
    closesAt: poll.closes_at,
    closedAt: poll.closed_at,
    createdAt: poll.created_at,
    options,
    myVotes,
  };
}

function broadcastUpdate(
  hub: Hub,
  conversationId: number,
  pollId: number,
  action: "created" | "voted" | "option" | "closed",
): void {
  hub.broadcast(conversationId, {
    t: "poll.updated",
    conversationId,
    pollId,
    action,
  });
}

export interface CreatePollInput {
  conversationId: number;
  createdBy: number;
  kind: PollKind;
  choice: PollChoice;
  question: string;
  options?: string[];
  durationHours?: number;
  now?: number;
  /**
   * Whether to charge `poll_create_cost` in the creation transaction. Action
   * proposals pass `false` because the action's own `default_cost` is charged
   * instead (`FR-59`, `FR-62`, `NFR-17`). Defaults to `true`.
   */
  charge?: boolean;
}

export function createPoll(
  db: Db,
  hub: Hub,
  input: CreatePollInput,
  logger?: EventLogger,
): PollView {
  const now = input.now ?? Date.now();
  if (!Number.isFinite(now)) throw validation("Invalid time");
  assertGroupAccess(db, input.conversationId, input.createdBy);

  if (input.kind !== "yes_no" && input.kind !== "fixed" && input.kind !== "open") {
    throw validation("kind must be yes_no, fixed or open");
  }
  if (input.choice !== "single" && input.choice !== "multiple") {
    throw validation("choice must be single or multiple");
  }
  const question = cleanQuestion(input.question);
  const durationHours = readDuration(input.durationHours);
  const options = cleanOptions(input.kind, input.options);
  const closesAt = Math.round(now + durationHours * 3_600_000);

  const pollId = db.transaction(() => {
    const inserted = db.run(
      `INSERT INTO polls (conversation_id, created_by, kind, choice, question, closes_at, closed_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, NULL, ?)`,
      input.conversationId,
      input.createdBy,
      input.kind,
      input.choice,
      question,
      closesAt,
      now,
    );
    const id = Number(inserted.lastInsertRowid);
    for (const option of options) {
      db.run(
        `INSERT INTO poll_options (poll_id, label, added_by, created_at) VALUES (?, ?, NULL, ?)`,
        id,
        option.label,
        now,
      );
    }
    if (input.charge !== false) {
      spend(db, {
        userId: input.createdBy,
        reason: "poll_create",
        cost: governanceSetting(db, "poll_create_cost"),
        refType: "poll",
        refId: id,
        now,
      });
    }
    return id;
  });

  const view = buildPollView(db, input.createdBy, pollId);
  broadcastUpdate(hub, view.conversationId, view.id, "created");
  emitEvent(logger, "poll.created", {
    pollId: view.id,
    conversationId: view.conversationId,
    createdBy: input.createdBy,
    kind: view.kind,
    choice: view.choice,
    options: view.options.length,
  });
  return view;
}

export function getPoll(db: Db, viewerId: number, pollId: number): PollView {
  const poll = loadPoll(db, pollId);
  assertGroupAccess(db, poll.conversation_id, viewerId);
  return buildPollView(db, viewerId, pollId);
}

export function listPolls(db: Db, viewerId: number, conversationId: number): PollView[] {
  assertGroupAccess(db, conversationId, viewerId);
  const rows = db.all<{ id: number }>(
    `SELECT id FROM polls WHERE conversation_id = ? ORDER BY id DESC`,
    conversationId,
  );
  return rows.map((row) => buildPollView(db, viewerId, row.id));
}

export function vote(
  db: Db,
  hub: Hub,
  userId: number,
  pollId: number,
  optionIds: number[],
  logger?: EventLogger,
): PollView {
  const poll = loadPoll(db, pollId);
  assertGroupAccess(db, poll.conversation_id, userId);

  const now = Date.now();
  if (isExpired(poll, now)) throw pollClosed();

  if (!Array.isArray(optionIds)) throw validation("optionIds must be an array");
  const ids: number[] = [];
  const seen = new Set<number>();
  for (const raw of optionIds) {
    if (typeof raw !== "number" || !Number.isInteger(raw) || raw <= 0) {
      throw validation("optionIds must be positive integers");
    }
    if (!seen.has(raw)) {
      seen.add(raw);
      ids.push(raw);
    }
  }
  if (ids.length === 0) throw validation("Select at least one option");
  if (poll.choice === "single" && ids.length !== 1) {
    throw validation("A single-choice poll accepts exactly one option");
  }

  const pollOptionIds = new Set(
    db
      .all<{ id: number }>(`SELECT id FROM poll_options WHERE poll_id = ?`, pollId)
      .map((row) => row.id),
  );
  for (const id of ids) {
    if (!pollOptionIds.has(id)) throw validation("Option does not belong to this poll");
  }

  db.transaction(() => {
    db.run(`DELETE FROM poll_votes WHERE poll_id = ? AND user_id = ?`, pollId, userId);
    for (const optionId of ids) {
      db.run(
        `INSERT INTO poll_votes (poll_id, user_id, option_id, created_at) VALUES (?, ?, ?, ?)`,
        pollId,
        userId,
        optionId,
        now,
      );
    }
  });

  const view = buildPollView(db, userId, pollId);
  broadcastUpdate(hub, view.conversationId, view.id, "voted");
  emitEvent(logger, "poll.voted", {
    pollId: view.id,
    conversationId: view.conversationId,
    userId,
    optionIds: ids.join(","),
    choices: ids.length,
  });
  return view;
}

export function addOption(
  db: Db,
  hub: Hub,
  userId: number,
  pollId: number,
  label: string,
  logger?: EventLogger,
): PollView {
  const poll = loadPoll(db, pollId);
  assertGroupAccess(db, poll.conversation_id, userId);

  if (poll.kind !== "open") {
    throw new AppError("not_open", "Options can only be added to open polls", 409);
  }
  const now = Date.now();
  if (isExpired(poll, now)) throw pollClosed();

  const clean = cleanLabel(label);
  const existing = db.all<{ label: string }>(
    `SELECT label FROM poll_options WHERE poll_id = ?`,
    pollId,
  );
  const key = clean.toLowerCase();
  for (const option of existing) {
    if (option.label.trim().toLowerCase() === key) {
      throw new AppError("duplicate_option", "An option with that label already exists", 409);
    }
  }

  const inserted = db.run(
    `INSERT INTO poll_options (poll_id, label, added_by, created_at) VALUES (?, ?, ?, ?)`,
    pollId,
    clean,
    userId,
    now,
  );
  const optionId = Number(inserted.lastInsertRowid);

  const view = buildPollView(db, userId, pollId);
  broadcastUpdate(hub, view.conversationId, view.id, "option");
  emitEvent(logger, "poll.option_added", {
    pollId: view.id,
    conversationId: view.conversationId,
    userId,
    optionId,
  });
  return view;
}

export function closePoll(
  db: Db,
  hub: Hub,
  actorId: number,
  pollId: number,
  logger?: EventLogger,
): PollView {
  const poll = loadPoll(db, pollId);
  const context = assertGroupAccess(db, poll.conversation_id, actorId);

  const permitted =
    poll.created_by === actorId || context.role === "owner" || context.isAdmin;
  if (!permitted) {
    throw new AppError("forbidden", "Only the creator, group owner or an admin can close this poll", 403);
  }

  if (poll.closed_at === null) {
    const now = Date.now();
    const changed = db.run(
      `UPDATE polls SET closed_at = ? WHERE id = ? AND closed_at IS NULL`,
      now,
      pollId,
    );
    if (changed.changes > 0) {
      broadcastUpdate(hub, poll.conversation_id, pollId, "closed");
      emitEvent(logger, "poll.closed", {
        pollId,
        conversationId: poll.conversation_id,
        actorId,
        automatic: false,
      });
    }
  }
  return buildPollView(db, actorId, pollId);
}

export function closeExpired(
  db: Db,
  hub: Hub,
  now: number,
  logger?: EventLogger,
): number {
  const expired = db.all<{ id: number; conversation_id: number }>(
    `SELECT id, conversation_id FROM polls
      WHERE closed_at IS NULL AND closes_at <= ?
      ORDER BY id`,
    now,
  );
  const closed: { pollId: number; conversationId: number }[] = [];
  db.transaction(() => {
    for (const poll of expired) {
      const result = db.run(
        `UPDATE polls SET closed_at = ? WHERE id = ? AND closed_at IS NULL`,
        now,
        poll.id,
      );
      if (result.changes > 0) {
        closed.push({ pollId: poll.id, conversationId: poll.conversation_id });
      }
    }
  });

  for (const poll of closed) {
    broadcastUpdate(hub, poll.conversationId, poll.pollId, "closed");
    emitEvent(logger, "poll.closed", {
      pollId: poll.pollId,
      conversationId: poll.conversationId,
      actorId: null,
      automatic: true,
    });
  }
  return closed.length;
}
