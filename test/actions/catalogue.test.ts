/**
 * Action catalogue: parsed parameter descriptors, enabled-only member listing,
 * admin update with validation, admin audit row and `action.updated` event
 * (`FR-59`, `FR-60`, `D-58`, `D-60`).
 */
import assert from "node:assert/strict";
import test from "node:test";
import { updateAction } from "../../src/server/actions/service.js";
import {
  api,
  captureLogger,
  makeActionsHarness,
  seedUser,
  type ErrorShape,
} from "./helpers.js";

interface ParameterShape {
  name: string;
  type: string;
  max?: number;
  default?: unknown;
  kind?: string;
}

interface ActionShape {
  id: number;
  kind: string;
  label: string;
  description: string | null;
  parameters: ParameterShape[];
  defaultCost: number;
  enabled: boolean;
}

const SEEDED_KINDS = [
  "set_channel_background",
  "clear_channel_background",
  "set_channel_topic",
  "set_member_flair",
  "suppress_member_flair",
  "overwrite_member_flair",
  "set_member_voice",
];

test("catalogue lists parsed descriptors and guards admin routes", async (t) => {
  const harness = await makeActionsHarness();
  t.after(() => harness.close());
  const admin = seedUser(harness, { handle: "admin", isAdmin: true });
  const member = seedUser(harness, { handle: "member" });

  const anonymous = await api(harness, null, "GET", "/api/actions");
  assert.equal(anonymous.statusCode, 401);

  const listed = await api(harness, member, "GET", "/api/actions");
  assert.equal(listed.statusCode, 200, listed.body);
  const actions = listed.json<{ actions: ActionShape[] }>().actions;
  assert.deepEqual(
    actions.map((action) => action.kind),
    SEEDED_KINDS,
  );
  assert.equal(actions.every((action) => action.enabled), true);

  const suppress = actions.find((action) => action.kind === "suppress_member_flair");
  assert.ok(suppress);
  assert.equal(suppress.defaultCost, 5);
  assert.deepEqual(suppress.parameters, [
    { name: "userId", type: "user" },
    { name: "durationHours", type: "number", default: 8 },
  ]);

  const topic = actions.find((action) => action.kind === "set_channel_topic");
  assert.deepEqual(topic?.parameters, [
    { name: "channelId", type: "conversation" },
    { name: "topic", type: "text", max: 140 },
  ]);

  const forbidden = await api(harness, member, "GET", "/api/admin/actions");
  assert.equal(forbidden.statusCode, 403);

  const adminList = await api(harness, admin, "GET", "/api/admin/actions");
  assert.equal(adminList.statusCode, 200, adminList.body);
  const adminActions = adminList.json<{ actions: ActionShape[] }>().actions;
  assert.equal(adminActions.length, 7);
  assert.deepEqual(
    adminActions.map((action) => action.kind),
    SEEDED_KINDS,
  );
});

test("admin update validates, audits, emits action.updated and toggles the member catalogue", async (t) => {
  const harness = await makeActionsHarness();
  t.after(() => harness.close());
  const admin = seedUser(harness, { handle: "admin", isAdmin: true });
  const member = seedUser(harness, { handle: "member" });

  const adminList = await api(harness, admin, "GET", "/api/admin/actions");
  const target = adminList
    .json<{ actions: ActionShape[] }>()
    .actions.find((action) => action.kind === "suppress_member_flair");
  assert.ok(target);

  const now = Date.parse("2026-12-22T10:00:00.000Z");
  const capture = captureLogger();
  const updated = updateAction(
    harness.db,
    admin.id,
    target.id,
    {
      label: "  Hide flair  ",
      description: "  Temporarily hide a member's flair  ",
      defaultCost: 7,
      enabled: false,
    },
    { ip: "203.0.113.5", now, logger: capture.logger },
  );
  assert.equal(updated.label, "Hide flair");
  assert.equal(updated.description, "Temporarily hide a member's flair");
  assert.equal(updated.defaultCost, 7);
  assert.equal(updated.enabled, false);
  assert.deepEqual(updated.parameters, target.parameters);
  assert.deepEqual(capture.events, ["action.updated"]);

  const row = harness.db.get<{
    label: string;
    description: string | null;
    default_cost: number;
    enabled: number;
    updated_at: number;
  }>(
    `SELECT label, description, default_cost, enabled, updated_at FROM actions WHERE id = ?`,
    target.id,
  );
  assert.deepEqual(row, {
    label: "Hide flair",
    description: "Temporarily hide a member's flair",
    default_cost: 7,
    enabled: 0,
    updated_at: now,
  });

  const audit = harness.db.get<{
    actor_id: number;
    action: string;
    target: string;
    detail: string;
    ip: string | null;
  }>(
    `SELECT actor_id, action, target, detail, ip FROM admin_audit ORDER BY id DESC LIMIT 1`,
  );
  assert.ok(audit);
  assert.equal(audit.actor_id, admin.id);
  assert.equal(audit.action, "action.update");
  assert.equal(audit.target, "action:suppress_member_flair");
  assert.equal(audit.ip, "203.0.113.x");
  const detail = JSON.parse(audit.detail) as {
    actionId: number;
    kind: string;
    before: { defaultCost: number; enabled: boolean };
    after: { defaultCost: number; enabled: boolean };
  };
  assert.equal(detail.actionId, target.id);
  assert.equal(detail.kind, "suppress_member_flair");
  assert.equal(detail.before.defaultCost, 5);
  assert.equal(detail.before.enabled, true);
  assert.equal(detail.after.defaultCost, 7);
  assert.equal(detail.after.enabled, false);

  // Disabled actions disappear from the member catalogue but stay admin-visible.
  const memberList = await api(harness, member, "GET", "/api/actions");
  assert.equal(memberList.statusCode, 200);
  assert.equal(
    memberList
      .json<{ actions: ActionShape[] }>()
      .actions.some((action) => action.kind === "suppress_member_flair"),
    false,
  );

  const adminAfter = await api(harness, admin, "GET", "/api/admin/actions");
  const disabled = adminAfter
    .json<{ actions: ActionShape[] }>()
    .actions.find((action) => action.id === target.id);
  assert.equal(disabled?.enabled, false);
  assert.equal(disabled?.label, "Hide flair");

  // HTTP patch round-trip and validation errors.
  const patched = await api(harness, admin, "PATCH", `/api/admin/actions/${target.id}`, {
    label: "Suppress flair",
    enabled: true,
    defaultCost: 5,
  });
  assert.equal(patched.statusCode, 200, patched.body);
  const patchedAction = patched.json<{ action: ActionShape }>().action;
  assert.equal(patchedAction.label, "Suppress flair");
  assert.equal(patchedAction.enabled, true);
  assert.equal(patchedAction.defaultCost, 5);

  for (const payload of [
    { label: "" },
    { label: "   " },
    { defaultCost: -1 },
    { defaultCost: 1.5 },
    { description: 5 },
    { enabled: "yes" },
    {},
  ]) {
    const bad = await api(harness, admin, "PATCH", `/api/admin/actions/${target.id}`, payload);
    assert.equal(bad.statusCode, 400, `${JSON.stringify(payload)} must be refused`);
  }

  const unknown = await api(harness, admin, "PATCH", "/api/admin/actions/99999", {
    label: "Nope",
  });
  assert.equal(unknown.statusCode, 404);
  assert.equal(unknown.json<ErrorShape>().error.code, "not_found");

  const notAdmin = await api(harness, member, "PATCH", `/api/admin/actions/${target.id}`, {
    label: "Nope",
  });
  assert.equal(notAdmin.statusCode, 403);
});
