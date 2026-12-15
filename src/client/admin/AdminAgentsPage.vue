<script setup lang="ts">
/**
 * Agents (`FR-49`, `FR-52`): directory contacts with a model configuration.
 * The table is the admin's index; the dialog covers every `agent_configs`
 * field. Deactivation is the DELETE route's soft delete, and the runs panel is
 * the read-only queue view (`GET /api/admin/agent-runs`).
 */
import { onMounted, ref } from "vue";
import { absoluteTime, relativeTime } from "../ui/format";
import { announce } from "../ui/status";
import Avatar from "../ui/Avatar.vue";
import AdminAgentDialog from "./AdminAgentDialog.vue";
import AdminDialog from "./AdminDialog.vue";
import {
  PROVIDER_LABELS,
  adminErrorMessage,
  createAdminAgent,
  deactivateAdminAgent,
  listAdminAgents,
  listAgentRuns,
  updateAdminAgent,
} from "./api";
import type { AdminAgent, AgentDraft, AgentRun, AgentRunStatus } from "./types";

const refreshButton = ref<HTMLButtonElement | null>(null);
const agents = ref<AdminAgent[]>([]);
const loading = ref(true);
const loaded = ref(false);
const error = ref<string | null>(null);

const runs = ref<AgentRun[]>([]);
const runsLoading = ref(true);
const runsLoaded = ref(false);
const runsError = ref<string | null>(null);

const RUN_LIMIT = 25;

const STATUS_LABELS: Record<AgentRunStatus, string> = {
  pending: "Pending",
  running: "Running",
  done: "Done",
  failed: "Failed",
};

function activeLabel(agent: AdminAgent): string {
  if (!agent.isActive) return "Deactivated";
  return agent.config.enabled ? "Enabled" : "Disabled";
}

function isEnabled(agent: AdminAgent): boolean {
  return agent.isActive && agent.config.enabled;
}

function runConversation(run: AgentRun): string {
  if (run.conversation.name !== null && run.conversation.name !== "") {
    return run.conversation.name;
  }
  if (run.conversation.kind === "dm") return "Direct message";
  return run.conversation.kind.charAt(0).toUpperCase() + run.conversation.kind.slice(1);
}

function tokenTotal(run: AgentRun): string {
  return `${run.inputTokens.toLocaleString()} in / ${run.outputTokens.toLocaleString()} out`;
}

function runCost(micros: number): string {
  return `$${(micros / 1_000_000).toFixed(4)}`;
}

function startedLabel(run: AgentRun): string {
  if (run.startedAt <= 0) return "—";
  return relativeTime(run.startedAt);
}

async function load(): Promise<void> {
  loading.value = true;
  error.value = null;
  try {
    agents.value = await listAdminAgents();
    loaded.value = true;
  } catch (cause) {
    error.value = adminErrorMessage(cause);
  } finally {
    loading.value = false;
  }
}

async function loadRuns(): Promise<void> {
  runsLoading.value = true;
  runsError.value = null;
  try {
    runs.value = await listAgentRuns(RUN_LIMIT);
    runsLoaded.value = true;
  } catch (cause) {
    runsError.value = adminErrorMessage(cause);
  } finally {
    runsLoading.value = false;
  }
}

// --- create / edit --------------------------------------------------------

const formOpen = ref(false);
const formMode = ref<"create" | "edit">("create");
const editing = ref<AdminAgent | null>(null);
const formBusy = ref(false);
const formError = ref<string | null>(null);
const formOpener = ref<HTMLElement | null>(null);

function openCreate(event: MouseEvent): void {
  formMode.value = "create";
  editing.value = null;
  formError.value = null;
  formOpen.value = true;
  formOpener.value = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
}

function openEdit(agent: AdminAgent, event: MouseEvent): void {
  formMode.value = "edit";
  editing.value = agent;
  formError.value = null;
  formOpen.value = true;
  formOpener.value = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
}

function closeForm(): void {
  if (formBusy.value) return;
  formOpen.value = false;
  editing.value = null;
  formError.value = null;
}

async function submitAgent(draft: AgentDraft): Promise<void> {
  if (formBusy.value) return;
  formBusy.value = true;
  formError.value = null;
  let created: AdminAgent | null = null;
  try {
    if (formMode.value === "create") {
      const { enabled, ...createBody } = draft;
      created = await createAdminAgent(createBody);
      if (!enabled) {
        const { handle: _handle, ...patch } = draft;
        await updateAdminAgent(created.id, { ...patch, enabled: false });
      }
      announce(`@${created.handle} created.`);
    } else {
      const target = editing.value;
      if (target === null) return;
      const { handle: _handle, ...patch } = draft;
      const updated = await updateAdminAgent(target.id, patch);
      announce(`@${updated.handle} saved.`);
    }
    formOpen.value = false;
    editing.value = null;
    await Promise.all([load(), loadRuns()]);
  } catch (cause) {
    const message = adminErrorMessage(cause);
    if (created !== null) {
      // The agent exists; the follow-up disable failed. Retry through PATCH.
      editing.value = created;
      formMode.value = "edit";
      formError.value = `The agent was created, but disabling it failed: ${message}`;
      await load();
    } else {
      formError.value = message;
    }
  } finally {
    formBusy.value = false;
  }
}

// --- deactivate -----------------------------------------------------------

const deactivateTarget = ref<AdminAgent | null>(null);
const deactivateOpener = ref<HTMLElement | null>(null);
const deactivateBusy = ref(false);
const deactivateError = ref<string | null>(null);

function openDeactivate(agent: AdminAgent, event: MouseEvent): void {
  deactivateError.value = null;
  deactivateTarget.value = agent;
  deactivateOpener.value = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
}

function closeDeactivate(): void {
  if (deactivateBusy.value) return;
  deactivateTarget.value = null;
  deactivateError.value = null;
}

async function confirmDeactivate(): Promise<void> {
  const target = deactivateTarget.value;
  if (target === null || deactivateBusy.value) return;
  deactivateBusy.value = true;
  deactivateError.value = null;
  try {
    await deactivateAdminAgent(target.id);
    announce(`@${target.handle} deactivated.`);
    deactivateOpener.value = refreshButton.value;
    await load();
    deactivateTarget.value = null;
  } catch (cause) {
    deactivateError.value = adminErrorMessage(cause);
  } finally {
    deactivateBusy.value = false;
  }
}

onMounted(() => {
  void load();
  void loadRuns();
});
</script>

<template>
  <div class="admin-page">
    <header class="admin-page__header">
      <div>
        <h1 class="admin-page__title">Agents</h1>
        <p class="admin-page__lede muted">
          Directory contacts backed by a provider model. Agents have no login and no presence; they
          answer once per mention in conversations they belong to.
        </p>
      </div>
      <div class="admin-page__actions">
        <button
          ref="refreshButton"
          type="button"
          class="button button--quiet"
          :disabled="loading"
          @click="load"
        >
          {{ loading ? "Refreshing…" : "Refresh" }}
        </button>
        <button type="button" class="button button--primary" @click="openCreate($event)">
          New agent
        </button>
      </div>
    </header>

    <p v-if="error" class="form__error" role="alert">
      {{ error }}
      <button type="button" class="admin-inline-button" @click="load">Retry</button>
    </p>

    <p v-if="loading && !loaded" class="muted admin-page__status" role="status">Loading agents…</p>

    <div v-else class="admin-table-wrap" tabindex="0" role="region" aria-label="Agents table">
      <table class="admin-table admin-table--actions">
        <thead>
          <tr>
            <th scope="col">Agent</th>
            <th scope="col">Provider</th>
            <th scope="col">Model</th>
            <th scope="col">Public</th>
            <th scope="col">Enabled</th>
            <th scope="col"><span class="visually-hidden">Actions</span></th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="agent in agents" :key="agent.id">
            <td data-label="Agent">
              <span class="agent-cell">
                <Avatar :url="agent.avatarUrl" :name="agent.displayName" :size="30" />
                <span class="agent-cell__text">
                  <span class="agent-cell__name">{{ agent.displayName }}</span>
                  <span class="agent-cell__handle">@{{ agent.handle }}</span>
                </span>
              </span>
            </td>
            <td data-label="Provider">{{ PROVIDER_LABELS[agent.config.provider] }}</td>
            <td data-label="Model" class="agent-model">{{ agent.config.model }}</td>
            <td data-label="Public">
              <span class="admin-badge" :data-on="agent.config.isPublic ? 'yes' : 'no'">
                {{ agent.config.isPublic ? "Public" : "Private" }}
              </span>
            </td>
            <td data-label="Enabled">
              <span class="admin-badge" :data-on="isEnabled(agent) ? 'yes' : 'no'">
                {{ activeLabel(agent) }}
              </span>
            </td>
            <td class="admin-table__actions" data-label="Actions">
              <div class="agent-actions">
                <button type="button" class="admin-action" @click="openEdit(agent, $event)">
                  Edit
                </button>
                <button
                  v-if="agent.isActive"
                  type="button"
                  class="admin-action admin-action--danger"
                  :disabled="deactivateBusy"
                  @click="openDeactivate(agent, $event)"
                >
                  Deactivate
                </button>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
      <p v-if="agents.length === 0" class="admin-page__status muted">
        No agents yet. Create one to add a contact to the directory.
      </p>
    </div>

    <section class="agent-runs" aria-labelledby="agent-runs-heading">
      <header class="agent-runs__head">
        <div>
          <h2 id="agent-runs-heading" class="agent-runs__title">Recent runs</h2>
          <p class="agent-runs__lede muted">
            The last {{ RUN_LIMIT }} agent invocations. Status, tool calls, tokens and cost come from
            the run queue.
          </p>
        </div>
        <button
          type="button"
          class="button button--quiet"
          :disabled="runsLoading"
          @click="loadRuns"
        >
          {{ runsLoading ? "Refreshing…" : "Refresh runs" }}
        </button>
      </header>

      <p v-if="runsError" class="form__error" role="alert">
        {{ runsError }}
        <button type="button" class="admin-inline-button" @click="loadRuns">Retry</button>
      </p>

      <p v-if="runsLoading && !runsLoaded" class="muted admin-page__status" role="status">
        Loading runs…
      </p>

      <div v-else class="admin-table-wrap" tabindex="0" role="region" aria-label="Agent runs">
        <table class="admin-table agent-runs__table">
          <thead>
            <tr>
              <th scope="col">Agent</th>
              <th scope="col">Conversation</th>
              <th scope="col">Status</th>
              <th scope="col">Tool calls</th>
              <th scope="col">Tokens</th>
              <th scope="col">Cost</th>
              <th scope="col">Started</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="run in runs" :key="run.id">
              <td data-label="Agent">@{{ run.agent.handle }}</td>
              <td data-label="Conversation">{{ runConversation(run) }}</td>
              <td data-label="Status">
                <span class="run-status" :data-status="run.status" :title="run.error ?? undefined">
                  {{ STATUS_LABELS[run.status] }}
                </span>
              </td>
              <td data-label="Tool calls">{{ run.toolCalls }}</td>
              <td data-label="Tokens" class="agent-run__tokens">{{ tokenTotal(run) }}</td>
              <td data-label="Cost" class="agent-run__cost">{{ runCost(run.costMicros) }}</td>
              <td
                data-label="Started"
                class="admin-table__muted"
                :title="run.startedAt > 0 ? absoluteTime(run.startedAt) : undefined"
              >
                {{ startedLabel(run) }}
              </td>
            </tr>
          </tbody>
        </table>
        <p v-if="runs.length === 0" class="admin-page__status muted">
          No agent runs yet. A run appears when an enabled agent is mentioned in a conversation
          where it is a member.
        </p>
      </div>
    </section>

    <AdminAgentDialog
      v-if="formOpen"
      :mode="formMode"
      :agent="editing"
      :busy="formBusy"
      :error="formError"
      :return-focus="formOpener"
      @close="closeForm"
      @submit="submitAgent"
    />

    <AdminDialog
      v-if="deactivateTarget !== null"
      labelledby="agent-deactivate-heading"
      :return-focus="deactivateOpener"
      @close="closeDeactivate"
    >
      <div class="admin-dialog-body">
        <h2 id="agent-deactivate-heading" class="admin-dialog-title">
          Deactivate @{{ deactivateTarget.handle }}?
        </h2>
        <p class="admin-dialog-text">
          The agent leaves the directory and stops answering. Its account and messages stay, so
          authored history remains intact.
        </p>
        <p v-if="deactivateError" class="form__error" role="alert">{{ deactivateError }}</p>
        <div class="admin-dialog-actions">
          <button type="button" class="button button--quiet" data-autofocus @click="closeDeactivate">
            Cancel
          </button>
          <button
            type="button"
            class="button button--danger"
            :disabled="deactivateBusy"
            @click="confirmDeactivate"
          >
            {{ deactivateBusy ? "Deactivating…" : "Deactivate" }}
          </button>
        </div>
      </div>
    </AdminDialog>
  </div>
</template>

<style scoped>
.admin-page {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.admin-page__header {
  display: flex;
  flex-wrap: wrap;
  gap: 16px;
  align-items: flex-start;
  justify-content: space-between;
}

.admin-page__actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.admin-page__title {
  font-size: var(--fs-24);
}

.admin-page__lede {
  max-width: 68ch;
  margin: 6px 0 0;
  font-size: var(--fs-14);
}

.admin-page__status {
  margin: 0;
  font-size: var(--fs-13);
}

.admin-table-wrap {
  position: relative;
  overflow-x: auto;
}

.admin-table {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--fs-13);
}

.admin-table th {
  padding: 8px 10px;
  border-bottom: 1px solid var(--line);
  color: var(--text-2);
  font-size: var(--fs-11);
  font-weight: var(--fw-600);
  letter-spacing: 0.04em;
  text-align: left;
  text-transform: uppercase;
  white-space: nowrap;
}

.admin-table td {
  padding: 8px 10px;
  border-bottom: 1px solid var(--line);
  vertical-align: middle;
}

.admin-table__muted {
  color: var(--text-2);
  white-space: nowrap;
}

.agent-cell {
  display: flex;
  gap: 8px;
  align-items: center;
}

.agent-cell__text {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.agent-cell__name {
  font-weight: var(--fw-600);
}

.agent-cell__handle {
  color: var(--text-2);
  font-size: var(--fs-12);
}

.agent-model {
  max-width: 22ch;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.admin-badge {
  display: inline-block;
  padding: 1px 8px;
  border: 1px solid var(--line);
  border-radius: var(--radius-pill);
  font-size: var(--fs-11);
  color: var(--text-2);
  white-space: nowrap;
}

.admin-badge[data-on="yes"] {
  border-color: var(--ok);
  color: var(--text);
  background: var(--ok-soft);
}

.agent-actions {
  display: flex;
  gap: 6px;
  justify-content: flex-end;
}

.admin-action {
  padding: 3px 8px;
  border: 1px solid var(--line);
  border-radius: var(--radius-pill);
  background: transparent;
  color: var(--text-2);
  font: inherit;
  font-size: var(--fs-12);
  white-space: nowrap;
  cursor: pointer;
}

.admin-action:hover:not(:disabled) {
  background: var(--surface-2);
  color: var(--text);
}

.admin-action:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.admin-action--danger {
  border-color: var(--err);
  color: var(--err);
}

.admin-action--danger:hover:not(:disabled) {
  background: var(--err-soft);
}

.admin-inline-button {
  margin-left: 6px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--text);
  font: inherit;
  font-size: var(--fs-12);
  text-decoration: underline;
  cursor: pointer;
}

.agent-runs {
  display: flex;
  flex-direction: column;
  gap: 12px;
  margin-top: 8px;
  padding-top: 18px;
  border-top: 1px solid var(--line);
}

.agent-runs__head {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  align-items: flex-start;
  justify-content: space-between;
}

.agent-runs__title {
  margin: 0;
  font-size: var(--fs-18);
}

.agent-runs__lede {
  max-width: 70ch;
  margin: 4px 0 0;
  font-size: var(--fs-13);
}

.run-status {
  display: inline-block;
  padding: 1px 8px;
  border: 1px solid var(--line);
  border-radius: var(--radius-pill);
  font-size: var(--fs-11);
  font-weight: var(--fw-600);
  color: var(--text-2);
  text-transform: capitalize;
  white-space: nowrap;
}

.run-status[data-status="done"] {
  border-color: var(--ok);
  background: var(--ok-soft);
  color: var(--text);
}

.run-status[data-status="running"],
.run-status[data-status="pending"] {
  border-color: var(--warn);
  background: var(--warn-soft);
  color: var(--text);
}

.run-status[data-status="failed"] {
  border-color: var(--err);
  background: var(--err-soft);
  color: var(--text);
}

.agent-run__tokens,
.agent-run__cost {
  white-space: nowrap;
}

.admin-dialog-body {
  width: min(420px, calc(100vw - 40px));
  padding: 20px;
}

.admin-dialog-title {
  margin-bottom: 8px;
  font-size: var(--fs-20);
}

.admin-dialog-text {
  margin-bottom: 12px;
  font-size: var(--fs-14);
  color: var(--text-2);
}

.admin-dialog-actions {
  display: flex;
  gap: 8px;
  justify-content: flex-end;
  margin-top: 12px;
}

@media (max-width: 640px) {
  .admin-table-wrap {
    overflow: visible;
  }

  .admin-table,
  .admin-table tbody,
  .admin-table tr,
  .admin-table td {
    display: block;
  }

  .admin-table thead {
    display: none;
  }

  .admin-table tbody {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .admin-table tr {
    padding: 10px 12px;
    border: 1px solid var(--line);
    border-radius: var(--radius-lg);
    background: var(--surface-1);
  }

  .admin-table td {
    display: flex;
    gap: 12px;
    align-items: flex-start;
    justify-content: space-between;
    padding: 4px 0;
    border: 0;
  }

  .admin-table td::before {
    content: attr(data-label);
    flex: 0 0 84px;
    color: var(--text-2);
    font-size: var(--fs-11);
    font-weight: var(--fw-600);
    letter-spacing: 0.04em;
    text-transform: uppercase;
  }

  .admin-table td:first-child {
    display: block;
    padding-bottom: 6px;
  }

  .admin-table td:first-child::before {
    display: none;
  }

  .admin-table td.admin-table__muted {
    white-space: normal;
  }

  .agent-model {
    max-width: none;
    overflow: visible;
    text-overflow: clip;
    white-space: normal;
    overflow-wrap: anywhere;
  }

  .agent-run__tokens {
    white-space: normal;
    overflow-wrap: anywhere;
    text-align: right;
  }

  .admin-table--actions td.admin-table__actions {
    margin-top: 4px;
    padding-top: 8px;
    border-top: 1px solid var(--line);
    justify-content: flex-end;
  }

  .admin-table--actions td.admin-table__actions::before {
    display: none;
  }

  .agent-actions {
    flex-wrap: wrap;
  }

  .admin-action {
    padding: 7px 12px;
    font-size: var(--fs-13);
  }
}
</style>
