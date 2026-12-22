<script setup lang="ts">
/**
 * Mini-apps console (`FR-64`…`FR-74`, `docs/09-miniapps.md` §10): installed
 * bundles with enable/disable, per-channel restriction, zip upload, delete and
 * the recent-sessions audit with an admin Cancel (full refund).
 */
import { computed, onMounted, ref } from "vue";
import { absoluteTime, relativeTime } from "../ui/format";
import { announce } from "../ui/status";
import AdminDialog from "./AdminDialog.vue";
import {
  adminErrorMessage,
  cancelAdminMiniAppSession,
  deleteAdminMiniApp,
  installAdminMiniApp,
  listAdminChannels,
  listAdminMiniApps,
  listAdminMiniAppSessions,
  updateAdminMiniApp,
} from "./api";
import type { AdminChannel, AdminMiniApp, AdminMiniAppSession } from "./types";

const SESSION_LIMIT = 50;

const apps = ref<AdminMiniApp[]>([]);
const channels = ref<AdminChannel[]>([]);
const loading = ref(true);
const loaded = ref(false);
const error = ref<string | null>(null);

const sessions = ref<AdminMiniAppSession[]>([]);
const sessionsLoading = ref(true);
const sessionsLoaded = ref(false);
const sessionsError = ref<string | null>(null);

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function channelName(id: number): string {
  const match = channels.value.find((channel) => channel.id === id);
  return match === undefined ? `#${id}` : match.name;
}

function restrictionLabel(app: AdminMiniApp): string {
  if (app.channelIds.length === 0) return "All channels";
  const names = app.channelIds.map(channelName);
  if (names.length <= 2) return names.join(", ");
  return `${names.slice(0, 2).join(", ")} +${names.length - 2}`;
}

const STATUS_LABELS: Record<AdminMiniAppSession["status"], string> = {
  open: "Open",
  settled: "Settled",
  cancelled: "Cancelled",
  abandoned: "Abandoned",
};

function payoutLabel(session: AdminMiniAppSession): string {
  if (session.payouts === null) return "—";
  if (session.payouts.length === 0) return "0";
  return String(session.paid);
}

function payoutDetail(session: AdminMiniAppSession): string {
  if (session.payouts === null || session.payouts.length === 0) return "";
  return session.payouts.map((payout) => `user ${payout.userId}: ${payout.amount}`).join(", ");
}

function whenLabel(session: AdminMiniAppSession): string {
  if (session.createdAt <= 0) return "—";
  return relativeTime(session.createdAt);
}

function sessionAppName(session: AdminMiniAppSession): string {
  const app = apps.value.find((entry) => entry.id === session.appId);
  return app?.name ?? (session.appName !== "" ? session.appName : session.appId);
}

function whenTitle(session: AdminMiniAppSession): string {
  return session.createdAt <= 0 ? "" : absoluteTime(session.createdAt);
}

async function loadApps(): Promise<void> {
  loading.value = true;
  error.value = null;
  try {
    apps.value = await listAdminMiniApps();
    loaded.value = true;
  } catch (cause) {
    error.value = adminErrorMessage(cause);
  } finally {
    loading.value = false;
  }
}

async function loadChannels(): Promise<void> {
  try {
    channels.value = await listAdminChannels();
  } catch (cause) {
    error.value = adminErrorMessage(cause);
  }
}

async function loadSessions(): Promise<void> {
  sessionsLoading.value = true;
  sessionsError.value = null;
  try {
    sessions.value = await listAdminMiniAppSessions(SESSION_LIMIT);
    sessionsLoaded.value = true;
  } catch (cause) {
    sessionsError.value = adminErrorMessage(cause);
  } finally {
    sessionsLoading.value = false;
  }
}

async function refresh(): Promise<void> {
  await Promise.all([loadApps(), loadChannels(), loadSessions()]);
}

// --- upload ----------------------------------------------------------------

const fileInput = ref<HTMLInputElement | null>(null);
const uploadBusy = ref(false);
const uploadError = ref<string | null>(null);
const uploadNotice = ref<string | null>(null);

async function upload(): Promise<void> {
  if (uploadBusy.value) return;
  const file = fileInput.value?.files?.[0] ?? null;
  if (file === undefined || file === null) {
    uploadError.value = "Choose a .zip bundle to upload.";
    return;
  }
  uploadBusy.value = true;
  uploadError.value = null;
  uploadNotice.value = null;
  try {
    await installAdminMiniApp(file);
    uploadNotice.value = `Installed ${file.name}. It stays disabled until you enable it.`;
    if (fileInput.value !== null) fileInput.value.value = "";
    announce(`${file.name} installed.`);
    await Promise.all([loadApps(), loadSessions()]);
  } catch (cause) {
    uploadError.value = adminErrorMessage(cause);
  } finally {
    uploadBusy.value = false;
  }
}

// --- enable/disable --------------------------------------------------------

const toggleBusy = ref<string | null>(null);

async function toggleEnabled(app: AdminMiniApp): Promise<void> {
  if (toggleBusy.value !== null) return;
  toggleBusy.value = app.id;
  error.value = null;
  try {
    await updateAdminMiniApp(app.id, { enabled: !app.enabled });
    announce(`${app.name} ${app.enabled ? "disabled" : "enabled"}.`);
    await loadApps();
  } catch (cause) {
    error.value = adminErrorMessage(cause);
  } finally {
    toggleBusy.value = null;
  }
}

// --- per-channel restriction editor ----------------------------------------

const channelsTarget = ref<AdminMiniApp | null>(null);
const channelsOpener = ref<HTMLElement | null>(null);
const channelsSelection = ref<Set<number>>(new Set());
const channelsBusy = ref(false);
const channelsError = ref<string | null>(null);

const channelsSummary = computed(() => {
  const count = channelsSelection.value.size;
  if (count === 0) return "No channels selected: the app is allowed in all channels.";
  return `${count} ${count === 1 ? "channel" : "channels"} selected.`;
});

function openChannels(app: AdminMiniApp, event: MouseEvent): void {
  channelsTarget.value = app;
  channelsSelection.value = new Set(app.channelIds);
  channelsError.value = null;
  channelsOpener.value = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
}

function closeChannels(): void {
  if (channelsBusy.value) return;
  channelsTarget.value = null;
  channelsError.value = null;
}

function toggleChannel(id: number): void {
  const next = new Set(channelsSelection.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  channelsSelection.value = next;
}

async function saveChannels(): Promise<void> {
  const target = channelsTarget.value;
  if (target === null || channelsBusy.value) return;
  channelsBusy.value = true;
  channelsError.value = null;
  try {
    await updateAdminMiniApp(target.id, {
      channelIds: [...channelsSelection.value].sort((a, b) => a - b),
    });
    announce(`Channel restriction saved for ${target.name}.`);
    channelsTarget.value = null;
    await loadApps();
  } catch (cause) {
    channelsError.value = adminErrorMessage(cause);
  } finally {
    channelsBusy.value = false;
  }
}

// --- delete ----------------------------------------------------------------

const deleteTarget = ref<AdminMiniApp | null>(null);
const deleteOpener = ref<HTMLElement | null>(null);
const deleteBusy = ref(false);
const deleteError = ref<string | null>(null);

function openDelete(app: AdminMiniApp, event: MouseEvent): void {
  if (app.builtin) return;
  deleteTarget.value = app;
  deleteError.value = null;
  deleteOpener.value = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
}

function closeDelete(): void {
  if (deleteBusy.value) return;
  deleteTarget.value = null;
  deleteError.value = null;
}

async function confirmDelete(): Promise<void> {
  const target = deleteTarget.value;
  if (target === null || deleteBusy.value) return;
  deleteBusy.value = true;
  deleteError.value = null;
  try {
    await deleteAdminMiniApp(target.id);
    announce(`${target.name} deleted.`);
    deleteTarget.value = null;
    await Promise.all([loadApps(), loadSessions()]);
  } catch (cause) {
    deleteError.value = adminErrorMessage(cause);
  } finally {
    deleteBusy.value = false;
  }
}

// --- cancel session --------------------------------------------------------

const cancelTarget = ref<AdminMiniAppSession | null>(null);
const cancelOpener = ref<HTMLElement | null>(null);
const cancelBusy = ref(false);
const cancelError = ref<string | null>(null);

function openCancel(session: AdminMiniAppSession, event: MouseEvent): void {
  cancelTarget.value = session;
  cancelError.value = null;
  cancelOpener.value = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
}

function closeCancel(): void {
  if (cancelBusy.value) return;
  cancelTarget.value = null;
  cancelError.value = null;
}

async function confirmCancel(): Promise<void> {
  const target = cancelTarget.value;
  if (target === null || cancelBusy.value) return;
  cancelBusy.value = true;
  cancelError.value = null;
  try {
    await cancelAdminMiniAppSession(target.id);
    announce(`Session #${target.id} cancelled; every stake was refunded.`);
    cancelTarget.value = null;
    await Promise.all([loadSessions(), loadApps()]);
  } catch (cause) {
    cancelError.value = adminErrorMessage(cause);
  } finally {
    cancelBusy.value = false;
  }
}

onMounted(() => {
  void refresh();
});
</script>

<template>
  <div class="admin-page">
    <header class="admin-page__header">
      <div>
        <h1 class="admin-page__title">Mini-apps</h1>
        <p class="admin-page__lede muted">
          Static bundles members can launch in a channel. Uploaded apps start disabled; built-ins
          can be disabled but not deleted. Cancelling a session refunds every stake.
        </p>
      </div>
      <button
        type="button"
        class="button button--quiet"
        :disabled="loading"
        @click="refresh"
      >
        {{ loading ? "Refreshing…" : "Refresh" }}
      </button>
    </header>

    <p v-if="error" class="form__error" role="alert">
      {{ error }}
      <button type="button" class="admin-inline-button" @click="refresh">Retry</button>
    </p>

    <section class="miniapps-upload" aria-labelledby="miniapps-upload-heading">
      <h2 id="miniapps-upload-heading" class="miniapps-section-title">Install a bundle</h2>
      <div class="miniapps-upload__row">
        <label class="visually-hidden" for="miniapps-upload-file">Bundle zip</label>
        <input
          id="miniapps-upload-file"
          ref="fileInput"
          class="miniapps-upload__input"
          type="file"
          accept=".zip,application/zip"
          :disabled="uploadBusy"
        />
        <button
          type="button"
          class="button button--primary"
          :disabled="uploadBusy"
          @click="upload"
        >
          {{ uploadBusy ? "Uploading…" : "Upload zip" }}
        </button>
      </div>
      <p v-if="uploadError" class="form__error" role="alert">{{ uploadError }}</p>
      <p v-if="uploadNotice" class="miniapps-notice" role="status">{{ uploadNotice }}</p>
    </section>

    <p v-if="loading && !loaded" class="muted admin-page__status" role="status">
      Loading mini-apps…
    </p>
    <p v-else-if="loaded && apps.length === 0" class="muted admin-page__status">
      No mini-apps installed.
    </p>

    <div
      v-else
      class="admin-table-wrap"
      tabindex="0"
      role="region"
      aria-label="Installed mini-apps"
    >
      <table class="admin-table admin-table--actions">
        <thead>
          <tr>
            <th scope="col">Name</th>
            <th scope="col">ID</th>
            <th scope="col">Version</th>
            <th scope="col">Enabled</th>
            <th scope="col">Stake / payout</th>
            <th scope="col">Storage</th>
            <th scope="col">Channels</th>
            <th scope="col"><span class="visually-hidden">Actions</span></th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="app in apps" :key="app.id">
            <td data-label="Name">
              <span class="app-cell">
                <span class="app-cell__name">{{ app.name }}</span>
                <span v-if="app.description" class="app-cell__description">
                  {{ app.description }}
                </span>
              </span>
            </td>
            <td data-label="ID">
              <code>{{ app.id }}</code>
              <span v-if="app.builtin" class="admin-badge miniapps-builtin">Built-in</span>
            </td>
            <td data-label="Version"><code>{{ app.version }}</code></td>
            <td data-label="Enabled">
              <button
                type="button"
                class="admin-toggle"
                role="switch"
                :aria-checked="app.enabled"
                :aria-label="`${app.enabled ? 'Disable' : 'Enable'} ${app.name}`"
                :disabled="toggleBusy !== null"
                @click="toggleEnabled(app)"
              >
                {{ toggleBusy === app.id ? "Saving…" : app.enabled ? "On" : "Off" }}
              </button>
            </td>
            <td data-label="Stake / payout" class="admin-table__muted">
              {{ app.maxStake }} / {{ app.maxPayout === 0 ? "pot" : app.maxPayout }}
            </td>
            <td data-label="Storage" class="admin-table__muted">
              {{ formatBytes(app.storageBytes) }}
            </td>
            <td data-label="Channels">
              <button
                type="button"
                class="admin-action"
                :title="restrictionLabel(app)"
                @click="openChannels(app, $event)"
              >
                {{ restrictionLabel(app) }}
              </button>
            </td>
            <td class="admin-table__actions" data-label="Actions">
              <div class="app-actions">
                <button
                  type="button"
                  class="admin-action admin-action--danger"
                  :disabled="app.builtin"
                  :title="app.builtin ? 'Built-in apps can only be disabled.' : undefined"
                  @click="openDelete(app, $event)"
                >
                  Delete
                </button>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <section class="miniapps-sessions" aria-labelledby="miniapps-sessions-heading">
      <header class="miniapps-sessions__head">
        <div>
          <h2 id="miniapps-sessions-heading" class="miniapps-section-title">
            Recent sessions
          </h2>
          <p class="miniapps-sessions__lede muted">
            The last {{ SESSION_LIMIT }} sessions with pot, payouts and any minted amount.
          </p>
        </div>
        <button
          type="button"
          class="button button--quiet"
          :disabled="sessionsLoading"
          @click="loadSessions"
        >
          {{ sessionsLoading ? "Refreshing…" : "Refresh sessions" }}
        </button>
      </header>

      <p v-if="sessionsError" class="form__error" role="alert">{{ sessionsError }}</p>

      <p
        v-if="sessionsLoading && !sessionsLoaded"
        class="muted admin-page__status"
        role="status"
      >
        Loading sessions…
      </p>
      <p
        v-else-if="sessionsLoaded && sessions.length === 0"
        class="muted admin-page__status"
      >
        No sessions yet.
      </p>

      <div
        v-else
        class="admin-table-wrap"
        tabindex="0"
        role="region"
        aria-label="Recent mini-app sessions"
      >
        <table class="admin-table admin-table--actions">
          <thead>
            <tr>
              <th scope="col">App</th>
              <th scope="col">Status</th>
              <th scope="col">Pot</th>
              <th scope="col">Payouts</th>
              <th scope="col">Minted</th>
              <th scope="col">When</th>
              <th scope="col"><span class="visually-hidden">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="session in sessions" :key="session.id">
              <td data-label="App">
                <span class="app-cell">
                  <span class="app-cell__name">{{ sessionAppName(session) }}</span>
                  <span class="app-cell__description">
                    <code>{{ session.appId }}</code> · session #{{ session.id }}
                  </span>
                </span>
              </td>
              <td data-label="Status">
                <span
                  class="session-status"
                  :data-status="session.status"
                >
                  {{ STATUS_LABELS[session.status] }}
                </span>
              </td>
              <td data-label="Pot" class="admin-table__muted">{{ session.pot }}</td>
              <td
                data-label="Payouts"
                class="admin-table__muted"
                :title="payoutDetail(session)"
              >
                {{ payoutLabel(session) }}
              </td>
              <td data-label="Minted" class="admin-table__muted">{{ session.minted }}</td>
              <td
                data-label="When"
                class="admin-table__muted"
                :title="whenTitle(session)"
              >
                {{ whenLabel(session) }}
              </td>
              <td class="admin-table__actions" data-label="Actions">
                <button
                  v-if="session.status === 'open'"
                  type="button"
                  class="admin-action admin-action--danger"
                  :disabled="cancelBusy"
                  @click="openCancel(session, $event)"
                >
                  Cancel
                </button>
                <span v-else class="admin-table__muted">—</span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <AdminDialog
      v-if="channelsTarget !== null"
      labelledby="miniapps-channels-heading"
      :return-focus="channelsOpener"
      @close="closeChannels"
    >
      <div class="admin-dialog-body">
        <h2 id="miniapps-channels-heading" class="admin-dialog-title">
          Channels for {{ channelsTarget.name }}
        </h2>
        <p class="admin-dialog-text">
          Leave every box unchecked to allow the app in all channels.
        </p>
        <p v-if="channels.length === 0" class="admin-dialog-text muted">
          No channels exist yet.
        </p>
        <ul v-else class="miniapps-channel-list">
          <li v-for="channel in channels" :key="channel.id">
            <label class="miniapps-channel-option">
              <input
                type="checkbox"
                :checked="channelsSelection.has(channel.id)"
                :disabled="channelsBusy"
                @change="toggleChannel(channel.id)"
              />
              <span>{{ channel.name }}</span>
              <span class="muted">#{{ channel.id }}</span>
            </label>
          </li>
        </ul>
        <p class="admin-dialog-text muted" role="status">{{ channelsSummary }}</p>
        <p v-if="channelsError" class="form__error" role="alert">{{ channelsError }}</p>
        <div class="admin-dialog-actions">
          <button
            type="button"
            class="button button--quiet"
            :disabled="channelsBusy"
            @click="closeChannels"
          >
            Cancel
          </button>
          <button
            type="button"
            class="button button--primary"
            :disabled="channelsBusy"
            @click="saveChannels"
          >
            {{ channelsBusy ? "Saving…" : "Save" }}
          </button>
        </div>
      </div>
    </AdminDialog>

    <AdminDialog
      v-if="deleteTarget !== null"
      labelledby="miniapps-delete-heading"
      :return-focus="deleteOpener"
      @close="closeDelete"
    >
      <div class="admin-dialog-body">
        <h2 id="miniapps-delete-heading" class="admin-dialog-title">
          Delete {{ deleteTarget.name }}?
        </h2>
        <p class="admin-dialog-text">
          The bundle is removed from disk. This is refused while a session is open.
        </p>
        <p v-if="deleteError" class="form__error" role="alert">{{ deleteError }}</p>
        <div class="admin-dialog-actions">
          <button
            type="button"
            class="button button--quiet"
            data-autofocus
            :disabled="deleteBusy"
            @click="closeDelete"
          >
            Cancel
          </button>
          <button
            type="button"
            class="button button--danger"
            :disabled="deleteBusy"
            @click="confirmDelete"
          >
            {{ deleteBusy ? "Deleting…" : "Delete" }}
          </button>
        </div>
      </div>
    </AdminDialog>

    <AdminDialog
      v-if="cancelTarget !== null"
      labelledby="miniapps-cancel-heading"
      :return-focus="cancelOpener"
      @close="closeCancel"
    >
      <div class="admin-dialog-body">
        <h2 id="miniapps-cancel-heading" class="admin-dialog-title">
          Cancel session #{{ cancelTarget.id }}?
        </h2>
        <p class="admin-dialog-text">
          Every stake in the session is refunded in full and the session is marked cancelled.
        </p>
        <p v-if="cancelError" class="form__error" role="alert">{{ cancelError }}</p>
        <div class="admin-dialog-actions">
          <button
            type="button"
            class="button button--quiet"
            data-autofocus
            :disabled="cancelBusy"
            @click="closeCancel"
          >
            Cancel
          </button>
          <button
            type="button"
            class="button button--danger"
            :disabled="cancelBusy"
            @click="confirmCancel"
          >
            {{ cancelBusy ? "Cancelling…" : "Cancel session & refund" }}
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

.admin-page__title {
  font-size: var(--fs-24);
}

.admin-page__lede {
  max-width: 72ch;
  margin: 6px 0 0;
  font-size: var(--fs-14);
}

.admin-page__status {
  margin: 0;
  font-size: var(--fs-13);
}

.miniapps-section-title {
  margin: 0;
  font-size: var(--fs-18);
}

.miniapps-upload {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 16px;
  border: 1px solid var(--line);
  border-radius: var(--radius-lg);
  background: var(--surface-1);
}

.miniapps-upload__row {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  align-items: center;
}

.miniapps-upload__input {
  max-width: 100%;
  font-size: var(--fs-13);
}

.miniapps-notice {
  margin: 0;
  font-size: var(--fs-12);
  color: var(--ok);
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

.app-cell {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.app-cell__name {
  font-weight: var(--fw-600);
}

.app-cell__description {
  color: var(--text-2);
  font-size: var(--fs-12);
}

.app-actions {
  display: flex;
  gap: 6px;
  justify-content: flex-end;
}

.admin-badge {
  display: inline-block;
  margin-left: 6px;
  padding: 1px 8px;
  border: 1px solid var(--line);
  border-radius: var(--radius-pill);
  font-size: var(--fs-11);
  color: var(--text-2);
  white-space: nowrap;
}

.miniapps-builtin {
  border-color: var(--accent);
  color: var(--text);
}

.admin-toggle {
  padding: 2px 10px;
  border: 1px solid var(--line);
  border-radius: var(--radius-pill);
  background: transparent;
  color: var(--text-2);
  font: inherit;
  font-size: var(--fs-12);
  font-weight: var(--fw-600);
  cursor: pointer;
}

.admin-toggle[aria-checked="true"] {
  border-color: var(--ok);
  background: var(--ok-soft);
  color: var(--text);
}

.admin-toggle:disabled {
  opacity: 0.5;
  cursor: not-allowed;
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

.miniapps-sessions {
  display: flex;
  flex-direction: column;
  gap: 12px;
  margin-top: 8px;
  padding-top: 18px;
  border-top: 1px solid var(--line);
}

.miniapps-sessions__head {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  align-items: flex-start;
  justify-content: space-between;
}

.miniapps-sessions__lede {
  max-width: 70ch;
  margin: 4px 0 0;
  font-size: var(--fs-13);
}

.session-status {
  display: inline-block;
  padding: 1px 8px;
  border: 1px solid var(--line);
  border-radius: var(--radius-pill);
  font-size: var(--fs-11);
  font-weight: var(--fw-600);
  color: var(--text-2);
  white-space: nowrap;
}

.session-status[data-status="open"] {
  border-color: var(--warn);
  background: var(--warn-soft);
  color: var(--text);
}

.session-status[data-status="settled"] {
  border-color: var(--ok);
  background: var(--ok-soft);
  color: var(--text);
}

.session-status[data-status="cancelled"],
.session-status[data-status="abandoned"] {
  border-color: var(--err);
  background: var(--err-soft);
  color: var(--text);
}

.miniapps-channel-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 0 0 12px;
  padding: 0;
  list-style: none;
  max-height: 240px;
  overflow-y: auto;
}

.miniapps-channel-option {
  display: flex;
  gap: 8px;
  align-items: center;
  padding: 4px 2px;
  font-size: var(--fs-13);
  cursor: pointer;
}

.admin-dialog-body {
  width: min(460px, calc(100vw - 40px));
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
    padding-top: 0;
  }

  .admin-table td:last-child {
    padding-bottom: 0;
  }

  .app-actions {
    justify-content: flex-start;
  }
}
</style>
