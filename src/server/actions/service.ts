/**
 * Governance actions: the catalogue, proposals (a yes/no poll attached to a
 * parameterised effect) and the sweep that executes a passed proposal
 * (`FR-59`, `FR-60`, `D-58`, `D-60`, `D-64`, `NFR-17`, `NFR-18`).
 *
 * A proposal is charged exactly one `action_propose` spend (`default_cost` of
 * the chosen catalogue action) in the transaction that also inserts the
 * proposal. The attached poll is created with `charge: false` through the
 * polls service so `poll_create_cost` is not charged a second time.
 *
 * Pass rule: a closed yes/no poll passes when at least three members cast a
 * yes/no vote and Yes has a strict majority. A passed effect runs inside one
 * transaction with the `applied` status update; a throw rolls the effect back
 * and records `apply_failed` with the error message. Nothing is auto-undone.
 */
import type {
  ActionDefinition,
  ActionParameterSpec,
  ActionProposalStatus,
  ActionProposalView,
  ConversationKind,
  MembershipRole,
  PollView,
} from "../../shared/types.js";
import { appendAudit } from "../admin/audit.js";
import type { Db } from "../db.js";
import { AppError } from "../errors.js";
import { emitEvent, type EventLogger } from "../observability/events.js";
import { closeExpired, createPoll, getPoll } from "../polls/service.js";
import type { Hub } from "../realtime/hub.js";
import { applyEffect } from "../surfaces/effects.js";
import { spend } from "../tokens/ledger.js";

const MAX_QUESTION_CHARS = 200;
const MAX_LABEL_CHARS = 200;
const MAX_DESCRIPTION_CHARS = 1000;
const MAX_VOICE_CHARS = 32;
const QUORUM = 3;
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;

const PARAMETER_TYPES: readonly ActionParameterSpec["type"][] = [
  "user",
  "conversation",
  "text",
  "number",
  "media",
  "voice",
];

interface ActionRow {
  id: number;
  kind: string;
  label: string;
  description: string | null;
  parameters: string;
  default_cost: number;
  enabled: number;
}

interface ProposalRow {
  id: number;
  action_id: number;
  kind: string;
  conversation_id: number;
  proposed_by: number;
  params: string;
  poll_id: number | null;
  status: ActionProposalStatus;
  error: string | null;
  executed_at: number | null;
  created_at: number;
}

interface GroupContext {
  conversationId: number;
  role: MembershipRole;
  isAdmin: boolean;
}

const PROPOSAL_COLUMNS = `id, action_id, kind, conversation_id, proposed_by, params,
  poll_id, status, error, executed_at, created_at`;

function notFound(): AppError {
  return new AppError("not_found", "Not found", 404);
}

function validation(message: string): AppError {
  return new AppError("validation", message, 400);
}

function charLength(value: string): number {
  return Array.from(value).length;
}

function truncateText(value: string, max: number): string {
  const chars = Array.from(value);
  if (chars.length <= max) return value;
  return `${chars.slice(0, Math.max(0, max - 1)).join("")}…`;
}

function parseParameterSpecs(raw: string): ActionParameterSpec[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];

  const specs: ActionParameterSpec[] = [];
  for (const item of parsed) {
    if (typeof item !== "object" || item === null) continue;
    const record = item as Record<string, unknown>;
    const name = record.name;
    const type = record.type;
    if (typeof name !== "string" || name === "") continue;
    if (typeof type !== "string") continue;
    if (!(PARAMETER_TYPES as readonly string[]).includes(type)) continue;
    const spec: ActionParameterSpec = {
      name,
      type: type as ActionParameterSpec["type"],
    };
    if (typeof record.max === "number" && Number.isFinite(record.max)) {
      spec.max = record.max;
    }
    if (Object.prototype.hasOwnProperty.call(record, "default")) {
      spec.default = record.default;
    }
    if (typeof record.kind === "string") spec.kind = record.kind;
    specs.push(spec);
  }
  return specs;
}

function toActionDefinition(row: ActionRow): ActionDefinition {
  return {
    id: row.id,
    kind: row.kind,
    label: row.label,
    description: row.description,
    parameters: parseParameterSpecs(row.parameters),
    defaultCost: row.default_cost,
    enabled: row.enabled === 1,
  };
}

function loadActionRow(db: Db, id: number): ActionRow {
  const row = db.get<ActionRow>(
    `SELECT id, kind, label, description, parameters, default_cost, enabled
       FROM actions WHERE id = ?`,
    id,
  );
  if (row === undefined) throw notFound();
  return row;
}

/** Every catalogue row, enabled or not, in id order. */
export function listActions(db: Db): ActionDefinition[] {
  return db
    .all<ActionRow>(
      `SELECT id, kind, label, description, parameters, default_cost, enabled
         FROM actions ORDER BY id`,
    )
    .map(toActionDefinition);
}

/** The enabled catalogue shown to signed-in members. */
export function listEnabledActions(db: Db): ActionDefinition[] {
  return db
    .all<ActionRow>(
      `SELECT id, kind, label, description, parameters, default_cost, enabled
         FROM actions WHERE enabled = 1 ORDER BY id`,
    )
    .map(toActionDefinition);
}

export interface UpdateActionPatch {
  label?: string;
  description?: string | null;
  defaultCost?: number;
  enabled?: boolean;
}

export interface UpdateActionOptions {
  ip?: string | null;
  now?: number;
  logger?: EventLogger;
}

function normalizeUpdateOptions(
  input: UpdateActionOptions | EventLogger | undefined,
): UpdateActionOptions {
  if (input === undefined) return {};
  const candidate = input as EventLogger;
  if (
    typeof candidate.info === "function" ||
    typeof candidate.warn === "function" ||
    typeof candidate.error === "function"
  ) {
    return { logger: candidate };
  }
  return input as UpdateActionOptions;
}

/**
 * Edits one catalogue row (`FR-60`, `D-60`), appending the admin audit row in
 * the same transaction and emitting `action.updated` after commit.
 */
export function updateAction(
  db: Db,
  adminId: number,
  id: number,
  patch: UpdateActionPatch,
  optionsInput?: UpdateActionOptions | EventLogger,
): ActionDefinition {
  const options = normalizeUpdateOptions(optionsInput);
  if (!Number.isInteger(id) || id <= 0) throw notFound();
  const existing = loadActionRow(db, id);

  const hasLabel = patch.label !== undefined;
  const hasDescription = patch.description !== undefined;
  const hasDefaultCost = patch.defaultCost !== undefined;
  const hasEnabled = patch.enabled !== undefined;
  if (!hasLabel && !hasDescription && !hasDefaultCost && !hasEnabled) {
    throw validation("No fields to update");
  }

  let label = existing.label;
  if (hasLabel) {
    if (typeof patch.label !== "string") throw validation("label must be a string");
    const trimmed = patch.label.trim();
    if (trimmed === "" || charLength(trimmed) > MAX_LABEL_CHARS) {
      throw validation(`label must be 1–${MAX_LABEL_CHARS} characters`);
    }
    label = trimmed;
  }

  let description = existing.description;
  if (hasDescription) {
    if (patch.description === null) {
      description = null;
    } else if (typeof patch.description === "string") {
      const trimmed = patch.description.trim();
      if (charLength(trimmed) > MAX_DESCRIPTION_CHARS) {
        throw validation(`description must be at most ${MAX_DESCRIPTION_CHARS} characters`);
      }
      description = trimmed === "" ? null : trimmed;
    } else {
      throw validation("description must be a string or null");
    }
  }

  let defaultCost = existing.default_cost;
  if (hasDefaultCost) {
    if (
      typeof patch.defaultCost !== "number" ||
      !Number.isSafeInteger(patch.defaultCost) ||
      patch.defaultCost < 0
    ) {
      throw validation("defaultCost must be a whole number of 0 or more");
    }
    defaultCost = patch.defaultCost;
  }

  let enabled = existing.enabled;
  if (hasEnabled) {
    if (typeof patch.enabled !== "boolean") throw validation("enabled must be a boolean");
    enabled = patch.enabled ? 1 : 0;
  }

  const now = options.now ?? Date.now();
  const updated = db.transaction(() => {
    db.run(
      `UPDATE actions
          SET label = ?, description = ?, default_cost = ?, enabled = ?, updated_at = ?
        WHERE id = ?`,
      label,
      description,
      defaultCost,
      enabled,
      now,
      id,
    );
    appendAudit(db, {
      actorId: adminId,
      action: "action.update",
      target: `action:${existing.kind}`,
      detail: JSON.stringify({
        actionId: id,
        kind: existing.kind,
        before: {
          label: existing.label,
          description: existing.description,
          defaultCost: existing.default_cost,
          enabled: existing.enabled === 1,
        },
        after: {
          label,
          description,
          defaultCost,
          enabled: enabled === 1,
        },
      }),
      ip: options.ip ?? null,
      now,
    });
    return loadActionRow(db, id);
  });

  emitEvent(options.logger, "action.updated", {
    actionId: updated.id,
    kind: updated.kind,
    adminId,
    defaultCost: updated.default_cost,
    enabled: updated.enabled === 1,
  });
  return toActionDefinition(updated);
}

/**
 * Resolves a proposal conversation to a group membership context. Non-members
 * get 404; readable non-group conversations answer `not_group` 400, matching
 * the polls service because proposals carry a poll.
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
      throw new AppError("not_group", "Actions are only available in groups", 400);
    }
    const member = db.get<{ ok: number }>(
      `SELECT 1 AS ok FROM conversation_members WHERE conversation_id = ? AND user_id = ?`,
      conversationId,
      userId,
    );
    if (user === undefined || member === undefined) throw notFound();
    throw new AppError("not_group", "Actions are only available in groups", 400);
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

function requirePositiveId(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
    throw validation(`${field} must be a positive integer`);
  }
  return value;
}

/**
 * Validates proposal parameters against the action's descriptors and fills in
 * declared defaults. Unknown keys are refused so a stored proposal only holds
 * parameters the catalogue declared.
 */
function validateParams(
  db: Db,
  specs: ActionParameterSpec[],
  raw: unknown,
): Record<string, unknown> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw validation("params must be an object");
  }
  const input = raw as Record<string, unknown>;
  const declared = new Set(specs.map((spec) => spec.name));
  for (const key of Object.keys(input)) {
    if (!declared.has(key)) throw validation(`Unknown parameter: ${key}`);
  }

  const result: Record<string, unknown> = {};
  for (const spec of specs) {
    const provided = Object.prototype.hasOwnProperty.call(input, spec.name)
      ? input[spec.name]
      : undefined;
    const value =
      provided === undefined && spec.default !== undefined ? spec.default : provided;
    if (value === undefined) throw validation(`${spec.name} is required`);
    if (value === null) throw validation(`${spec.name} is required`);

    switch (spec.type) {
      case "user": {
        const userId = requirePositiveId(value, spec.name);
        const row = db.get<{ id: number }>(
          `SELECT id FROM users WHERE id = ? AND is_active = 1`,
          userId,
        );
        if (row === undefined) throw validation(`${spec.name} must reference an existing user`);
        result[spec.name] = userId;
        break;
      }
      case "conversation": {
        const conversationId = requirePositiveId(value, spec.name);
        const row = db.get<{ id: number }>(
          `SELECT id FROM conversations WHERE id = ?`,
          conversationId,
        );
        if (row === undefined) {
          throw validation(`${spec.name} must reference an existing conversation`);
        }
        result[spec.name] = conversationId;
        break;
      }
      case "text": {
        if (typeof value !== "string") throw validation(`${spec.name} must be a string`);
        const trimmed = value.trim();
        const max = spec.max ?? MAX_QUESTION_CHARS;
        if (charLength(trimmed) > max) {
          throw validation(`${spec.name} must be at most ${max} characters`);
        }
        if (CONTROL_CHARACTERS.test(trimmed)) {
          throw validation(`${spec.name} must be a single line`);
        }
        result[spec.name] = trimmed;
        break;
      }
      case "number": {
        if (typeof value !== "number" || !Number.isFinite(value)) {
          throw validation(`${spec.name} must be a number`);
        }
        if (value <= 0) throw validation(`${spec.name} must be greater than zero`);
        if (spec.max !== undefined && value > spec.max) {
          throw validation(`${spec.name} must be at most ${spec.max}`);
        }
        result[spec.name] = value;
        break;
      }
      case "media": {
        const mediaId = requirePositiveId(value, spec.name);
        const row = db.get<{ kind: string }>(
          `SELECT kind FROM attachments WHERE id = ?`,
          mediaId,
        );
        if (row === undefined) throw validation(`${spec.name} must reference an existing media`);
        if (row.kind !== "image" || (spec.kind !== undefined && row.kind !== spec.kind)) {
          throw validation(`${spec.name} must reference an image attachment`);
        }
        result[spec.name] = mediaId;
        break;
      }
      case "voice": {
        if (typeof value !== "string") throw validation(`${spec.name} must be a string`);
        const trimmed = value.trim();
        const max = spec.max ?? MAX_VOICE_CHARS;
        if (trimmed === "" || charLength(trimmed) > max || CONTROL_CHARACTERS.test(trimmed)) {
          throw validation(`${spec.name} must be 1–${max} characters on one line`);
        }
        result[spec.name] = trimmed;
        break;
      }
      default:
        throw validation(`Unsupported parameter type for ${spec.name}`);
    }
  }
  return result;
}

function formatParamValue(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value);
}

function buildQuestion(label: string, params: Record<string, unknown>, order: string[]): string {
  const keys = order.filter((key) => Object.prototype.hasOwnProperty.call(params, key));
  for (const key of Object.keys(params)) {
    if (!keys.includes(key)) keys.push(key);
  }
  const summary = keys
    .map((key) => `${key}=${formatParamValue(params[key])}`)
    .join(", ");
  const full = summary === "" ? label : `${label}: ${summary}`;
  return truncateText(full, MAX_QUESTION_CHARS);
}

function parseProposalParams(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // A malformed stored value is surfaced as empty params on read; the sweep
    // records `apply_failed` when it tries to parse it.
  }
  return {};
}

function parseStoredParams(raw: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("Stored proposal params are not an object");
  }
  return parsed as Record<string, unknown>;
}

function toProposalView(row: ProposalRow): ActionProposalView {
  return {
    id: row.id,
    actionId: row.action_id,
    kind: row.kind,
    conversationId: row.conversation_id,
    proposedBy: row.proposed_by,
    params: parseProposalParams(row.params),
    pollId: row.poll_id,
    status: row.status,
    error: row.error,
    createdAt: row.created_at,
    executedAt: row.executed_at,
  };
}

function loadProposalRow(db: Db, proposalId: number): ProposalRow {
  const row = db.get<ProposalRow>(
    `SELECT ${PROPOSAL_COLUMNS} FROM action_proposals WHERE id = ?`,
    proposalId,
  );
  if (row === undefined) throw notFound();
  return row;
}

export interface ProposeActionInput {
  conversationId: number;
  proposedBy: number;
  kind: string;
  params: unknown;
  durationHours?: number;
  now?: number;
}

export interface ProposeActionResult {
  proposal: ActionProposalView;
  poll: PollView;
}

/**
 * Proposes one catalogue action in a group (`FR-59`, `FR-62`). Charges only the
 * action's `default_cost` as `action_propose`, creates the yes/no poll without
 * the poll creation cost, and records the proposal with status `open`.
 */
export function proposeAction(
  db: Db,
  hub: Hub,
  input: ProposeActionInput,
  logger?: EventLogger,
): ProposeActionResult {
  const now = input.now ?? Date.now();
  if (!Number.isFinite(now)) throw validation("Invalid time");
  assertGroupAccess(db, input.conversationId, input.proposedBy);

  if (typeof input.kind !== "string" || input.kind.trim() === "") {
    throw validation("kind is required");
  }
  const action = db.get<ActionRow>(
    `SELECT id, kind, label, description, parameters, default_cost, enabled
       FROM actions WHERE kind = ?`,
    input.kind,
  );
  if (action === undefined) {
    throw new AppError("action_not_found", "Action not found", 404);
  }
  if (action.enabled !== 1) {
    throw new AppError("action_disabled", "This action is disabled", 400);
  }

  const specs = parseParameterSpecs(action.parameters);
  const params = validateParams(db, specs, input.params);
  const question = buildQuestion(
    action.label,
    params,
    specs.map((spec) => spec.name),
  );

  const result = db.transaction(() => {
    const inserted = db.run(
      `INSERT INTO action_proposals
         (action_id, kind, conversation_id, proposed_by, params, poll_id, status, error, executed_at, created_at)
       VALUES (?, ?, ?, ?, ?, NULL, 'open', NULL, NULL, ?)`,
      action.id,
      action.kind,
      input.conversationId,
      input.proposedBy,
      JSON.stringify(params),
      now,
    );
    const proposalId = Number(inserted.lastInsertRowid);
    spend(db, {
      userId: input.proposedBy,
      reason: "action_propose",
      cost: action.default_cost,
      refType: "action_proposal",
      refId: proposalId,
      now,
    });
    const poll = createPoll(
      db,
      hub,
      {
        conversationId: input.conversationId,
        createdBy: input.proposedBy,
        kind: "yes_no",
        choice: "single",
        question,
        ...(input.durationHours === undefined ? {} : { durationHours: input.durationHours }),
        now,
        charge: false,
      },
      logger,
    );
    db.run(`UPDATE action_proposals SET poll_id = ? WHERE id = ?`, poll.id, proposalId);
    return { proposal: toProposalView(loadProposalRow(db, proposalId)), poll };
  });

  emitEvent(logger, "action.proposed", {
    proposalId: result.proposal.id,
    actionId: action.id,
    kind: action.kind,
    conversationId: input.conversationId,
    proposedBy: input.proposedBy,
    pollId: result.poll.id,
  });
  return result;
}

/** Proposals for one group, newest first; non-members get 404. */
export function listProposals(
  db: Db,
  viewerId: number,
  conversationId: number,
): ActionProposalView[] {
  assertGroupAccess(db, conversationId, viewerId);
  return db
    .all<ProposalRow>(
      `SELECT ${PROPOSAL_COLUMNS} FROM action_proposals
        WHERE conversation_id = ? ORDER BY id DESC`,
      conversationId,
    )
    .map(toProposalView);
}

export interface ActionProposalDetail {
  proposal: ActionProposalView;
  poll: PollView | null;
}

/** One proposal and its attached poll; non-members get 404. */
export function getProposal(
  db: Db,
  viewerId: number,
  proposalId: number,
): ActionProposalDetail {
  const row = loadProposalRow(db, proposalId);
  assertGroupAccess(db, row.conversation_id, viewerId);
  const poll = row.poll_id === null ? null : getPoll(db, viewerId, row.poll_id);
  return { proposal: toProposalView(row), poll };
}

function tallyYesNo(db: Db, pollId: number): { yes: number; no: number; cast: number } {
  const options = db.all<{ id: number; label: string }>(
    `SELECT id, label FROM poll_options WHERE poll_id = ?`,
    pollId,
  );
  const yesIds = new Set<number>();
  const noIds = new Set<number>();
  for (const option of options) {
    const label = option.label.trim().toLowerCase();
    if (label === "yes") yesIds.add(option.id);
    else if (label === "no") noIds.add(option.id);
  }

  const votes = db.all<{ user_id: number; option_id: number }>(
    `SELECT user_id, option_id FROM poll_votes WHERE poll_id = ?`,
    pollId,
  );
  const yesVoters = new Set<number>();
  const noVoters = new Set<number>();
  const castVoters = new Set<number>();
  for (const vote of votes) {
    if (yesIds.has(vote.option_id)) {
      yesVoters.add(vote.user_id);
      castVoters.add(vote.user_id);
    } else if (noIds.has(vote.option_id)) {
      noVoters.add(vote.user_id);
      castVoters.add(vote.user_id);
    }
  }
  return { yes: yesVoters.size, no: noVoters.size, cast: castVoters.size };
}

function processProposal(
  db: Db,
  hub: Hub,
  row: ProposalRow,
  now: number,
  logger: EventLogger | undefined,
): boolean {
  if (row.poll_id === null) return false;
  const tally = tallyYesNo(db, row.poll_id);
  const passed = tally.cast >= QUORUM && tally.yes > tally.no;

  if (!passed) {
    const changed = db.transaction(() => {
      return db.run(
        `UPDATE action_proposals SET status = 'cancelled'
          WHERE id = ? AND status = 'open'`,
        row.id,
      ).changes;
    });
    return changed > 0;
  }

  let applied = false;
  let failure: string | null = null;
  try {
    db.transaction(() => {
      const params = parseStoredParams(row.params);
      applyEffect(
        db,
        hub,
        row.kind,
        { ...params, proposalId: row.id },
        now,
        { logger, proposerId: row.proposed_by },
      );
      const changed = db.run(
        `UPDATE action_proposals
            SET status = 'applied', executed_at = ?, error = NULL
          WHERE id = ? AND status = 'open'`,
        now,
        row.id,
      ).changes;
      if (changed === 0) throw new Error("Proposal is no longer open");
      applied = true;
    });
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error);
  }

  if (applied) {
    emitEvent(logger, "action.applied", {
      proposalId: row.id,
      actionId: row.action_id,
      kind: row.kind,
      conversationId: row.conversation_id,
      proposedBy: row.proposed_by,
      pollId: row.poll_id,
    });
    return true;
  }

  const message = failure ?? "Action failed";
  const changed = db.run(
    `UPDATE action_proposals
        SET status = 'apply_failed', executed_at = ?, error = ?
      WHERE id = ? AND status = 'open'`,
    now,
    message,
    row.id,
  ).changes;
  if (changed > 0) {
    emitEvent(
      logger,
      "action.apply_failed",
      {
        proposalId: row.id,
        actionId: row.action_id,
        kind: row.kind,
        conversationId: row.conversation_id,
        proposedBy: row.proposed_by,
        pollId: row.poll_id,
        error: message,
      },
      "warn",
    );
    return true;
  }
  return false;
}

/**
 * Resolves every open proposal whose poll is closed: a passed proposal applies
 * its effect and is marked `applied`, a thrown effect records `apply_failed`
 * with the message, and anything else becomes `cancelled`. Safe to call
 * repeatedly: only `open` rows transition, and each transition happens in one
 * transaction. Returns the number of proposals transitioned.
 */
export function sweepProposals(
  db: Db,
  hub: Hub,
  now: number = Date.now(),
  logger?: EventLogger,
): number {
  if (!Number.isFinite(now)) throw validation("Invalid time");
  // A poll whose deadline passed is closed even if the polls sweep has not run
  // yet; closing it here keeps the proposal sweep from skipping a passed poll.
  closeExpired(db, hub, now, logger);
  const rows = db.all<ProposalRow>(
    `SELECT ap.id, ap.action_id, ap.kind, ap.conversation_id, ap.proposed_by, ap.params,
            ap.poll_id, ap.status, ap.error, ap.executed_at, ap.created_at
       FROM action_proposals ap
       JOIN polls p ON p.id = ap.poll_id
      WHERE ap.status = 'open' AND p.closed_at IS NOT NULL
      ORDER BY ap.id`,
  );

  let processed = 0;
  for (const row of rows) {
    if (processProposal(db, hub, row, now, logger)) processed += 1;
  }
  return processed;
}
