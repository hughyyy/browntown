<script setup lang="ts">
/**
 * Users (`FR-52a`): searchable directory with role and active state, promote/
 * demote, deactivate/activate (confirmed) and a one-time password-reset link
 * shown for copying. The signed-in admin cannot demote or deactivate themself;
 * the server remains the authority for the last admin.
 */
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import Avatar from "../ui/Avatar.vue";
import { absoluteTime, relativeTime } from "../ui/format";
import { useSession } from "../session";
import { announce } from "../ui/status";
import AdminDialog from "./AdminDialog.vue";
import { adminErrorMessage, createResetLink, listAdminUsers, patchAdminUser } from "./api";
import { copyText } from "./clipboard";
import type { AdminUser, ResetLink } from "./types";

const { me } = useSession();

const refreshButton = ref<HTMLButtonElement | null>(null);
const query = ref("");
const users = ref<AdminUser[]>([]);
const loading = ref(true);
const loaded = ref(false);
const error = ref<string | null>(null);

let debounce = 0;
let sequence = 0;

const selfId = computed(() => me.value?.user.id ?? 0);

async function load(): Promise<void> {
  const own = ++sequence;
  loading.value = true;
  error.value = null;
  try {
    const list = await listAdminUsers(query.value);
    if (own !== sequence) return;
    users.value = list;
    loaded.value = true;
  } catch (cause) {
    if (own === sequence) error.value = adminErrorMessage(cause);
  } finally {
    if (own === sequence) loading.value = false;
  }
}

function schedule(): void {
  clearTimeout(debounce);
  debounce = window.setTimeout(() => void load(), 250);
}

function lastSeen(user: AdminUser): string {
  return user.lastSeenAt === null ? "Never" : relativeTime(user.lastSeenAt);
}

function selectInput(event: Event): void {
  const target = event.target;
  if (target instanceof HTMLInputElement) target.select();
}

// --- role -----------------------------------------------------------------

const roleBusy = ref<number | null>(null);

async function toggleRole(user: AdminUser): Promise<void> {
  if (roleBusy.value !== null || user.id === selfId.value) return;
  roleBusy.value = user.id;
  error.value = null;
  try {
    await patchAdminUser(user.id, { isAdmin: !user.isAdmin });
    announce(user.isAdmin ? `@${user.handle} is no longer an admin.` : `@${user.handle} is now an admin.`);
    await load();
  } catch (cause) {
    error.value = adminErrorMessage(cause);
  } finally {
    roleBusy.value = null;
  }
}

// --- active ---------------------------------------------------------------

const statusTarget = ref<AdminUser | null>(null);
const statusOpener = ref<HTMLElement | null>(null);
const statusBusy = ref(false);
const statusError = ref<string | null>(null);

function openStatus(user: AdminUser, event: MouseEvent): void {
  if (user.id === selfId.value) return;
  statusError.value = null;
  statusTarget.value = user;
  statusOpener.value = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
}

function closeStatus(): void {
  if (statusBusy.value) return;
  statusTarget.value = null;
  statusError.value = null;
}

async function confirmStatus(): Promise<void> {
  const target = statusTarget.value;
  if (target === null || statusBusy.value) return;
  statusBusy.value = true;
  statusError.value = null;
  try {
    await patchAdminUser(target.id, { isActive: !target.isActive });
    announce(
      target.isActive
        ? `@${target.handle} deactivated.`
        : `@${target.handle} activated.`,
    );
    statusOpener.value = refreshButton.value;
    await load();
    statusTarget.value = null;
  } catch (cause) {
    statusError.value = adminErrorMessage(cause);
  } finally {
    statusBusy.value = false;
  }
}

// --- reset link -----------------------------------------------------------

const resetTarget = ref<AdminUser | null>(null);
const resetOpener = ref<HTMLElement | null>(null);
const resetLink = ref<ResetLink | null>(null);
const resetBusy = ref(false);
const resetError = ref<string | null>(null);
const resetCopied = ref(false);
const resetInput = ref<HTMLInputElement | null>(null);

async function openReset(user: AdminUser, event: MouseEvent): Promise<void> {
  resetTarget.value = user;
  resetOpener.value = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
  resetLink.value = null;
  resetError.value = null;
  resetCopied.value = false;
  resetBusy.value = true;
  try {
    resetLink.value = await createResetLink(user.id);
  } catch (cause) {
    resetError.value = adminErrorMessage(cause);
  } finally {
    resetBusy.value = false;
  }
}

function closeReset(): void {
  resetTarget.value = null;
  resetLink.value = null;
  resetError.value = null;
  resetCopied.value = false;
}

async function copyReset(): Promise<void> {
  const link = resetLink.value;
  if (link === null) return;
  const copied = await copyText(link.url, resetInput.value);
  resetCopied.value = copied;
  if (copied) {
    resetError.value = null;
    announce("Reset link copied.");
  } else {
    resetError.value = "Copying was blocked. Select the link and copy it.";
  }
}

onMounted(() => {
  void load();
});

onBeforeUnmount(() => {
  clearTimeout(debounce);
  sequence += 1;
});
</script>

<template>
  <div class="admin-page">
    <header class="admin-page__header">
      <div>
        <h1 class="admin-page__title">Users</h1>
        <p class="admin-page__lede muted">
          Search the registered accounts, change an admin role, deactivate someone, or mint a
          one-time password-reset link.
        </p>
      </div>
      <button
        ref="refreshButton"
        type="button"
        class="button button--quiet"
        :disabled="loading"
        @click="load"
      >
        {{ loading ? "Refreshing…" : "Refresh" }}
      </button>
    </header>

    <div class="admin-page__search">
      <label class="visually-hidden" for="admin-user-search">Search users</label>
      <input
        id="admin-user-search"
        v-model="query"
        class="input"
        type="search"
        maxlength="64"
        placeholder="Search by handle or display name"
        autocomplete="off"
        @input="schedule"
      />
      <span class="admin-page__count muted" role="status">
        {{ loaded ? `${users.length} ${users.length === 1 ? "user" : "users"}` : "" }}
      </span>
    </div>

    <p v-if="error" class="form__error" role="alert">
      {{ error }}
      <button type="button" class="admin-inline-button" @click="load">Retry</button>
    </p>

    <p v-if="loading && !loaded" class="muted admin-page__status" role="status">Loading users…</p>

    <div v-else class="admin-table-wrap" tabindex="0" role="region" aria-label="Users table">
      <table class="admin-table admin-table--actions">
        <thead>
          <tr>
            <th scope="col">Person</th>
            <th scope="col">Role</th>
            <th scope="col">Active</th>
            <th scope="col">Last seen</th>
            <th scope="col"><span class="visually-hidden">Actions</span></th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="user in users" :key="user.id">
            <td data-label="Person">
              <span class="user-cell">
                <Avatar :url="user.avatarUrl" :name="user.displayName" :size="28" />
                <span class="user-cell__text">
                  <span class="user-cell__name">{{ user.displayName }}</span>
                  <span class="user-cell__handle">@{{ user.handle }}</span>
                </span>
              </span>
            </td>
            <td data-label="Role">
              <span class="admin-badge" :data-on="user.isAdmin ? 'yes' : 'no'">
                {{ user.isAdmin ? "Admin" : "Member" }}
              </span>
            </td>
            <td data-label="Active">
              <span class="admin-badge" :data-on="user.isActive ? 'yes' : 'no'">
                {{ user.isActive ? "Active" : "Deactivated" }}
              </span>
            </td>
            <td
              class="admin-table__muted"
              data-label="Last seen"
              :title="user.lastSeenAt === null ? 'Never' : absoluteTime(user.lastSeenAt)"
            >
              {{ lastSeen(user) }}
            </td>
            <td class="admin-table__actions" data-label="Actions">
              <div class="user-actions">
                <button
                  type="button"
                  class="admin-action"
                  :disabled="roleBusy !== null || user.id === selfId"
                  :title="user.id === selfId ? 'You cannot change your own admin role.' : undefined"
                  @click="toggleRole(user)"
                >
                  {{ roleBusy === user.id ? "Saving…" : user.isAdmin ? "Demote" : "Promote" }}
                </button>
                <button
                  type="button"
                  class="admin-action"
                  :class="{ 'admin-action--danger': user.isActive }"
                  :disabled="user.id === selfId"
                  :title="user.id === selfId ? 'You cannot deactivate yourself.' : undefined"
                  @click="openStatus(user, $event)"
                >
                  {{ user.isActive ? "Deactivate" : "Activate" }}
                </button>
                <button type="button" class="admin-action" @click="openReset(user, $event)">
                  Reset link
                </button>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
      <p v-if="users.length === 0" class="admin-page__status muted">
        {{ query.trim() === "" ? "No users yet." : `No users match “${query}”.` }}
      </p>
    </div>

    <AdminDialog
      v-if="statusTarget !== null"
      labelledby="admin-status-heading"
      :return-focus="statusOpener"
      @close="closeStatus"
    >
      <div class="admin-dialog-body">
        <h2 id="admin-status-heading" class="admin-dialog-title">
          {{ statusTarget.isActive ? "Deactivate" : "Activate" }} @{{ statusTarget.handle }}?
        </h2>
        <p class="admin-dialog-text">
          <template v-if="statusTarget.isActive">
            They are signed out immediately and cannot sign in until reactivated.
          </template>
          <template v-else>They can sign in again and use the group normally.</template>
        </p>
        <p v-if="statusError" class="form__error" role="alert">{{ statusError }}</p>
        <div class="admin-dialog-actions">
          <button type="button" class="button button--quiet" data-autofocus @click="closeStatus">
            Cancel
          </button>
          <button
            type="button"
            class="button"
            :class="statusTarget.isActive ? 'button--danger' : 'button--primary'"
            :disabled="statusBusy"
            @click="confirmStatus"
          >
            {{ statusBusy ? "Saving…" : statusTarget.isActive ? "Deactivate" : "Activate" }}
          </button>
        </div>
      </div>
    </AdminDialog>

    <AdminDialog
      v-if="resetTarget !== null"
      labelledby="admin-reset-heading"
      :return-focus="resetOpener"
      @close="closeReset"
    >
      <div class="admin-dialog-body admin-dialog-body--wide">
        <h2 id="admin-reset-heading" class="admin-dialog-title">
          Reset link for @{{ resetTarget.handle }}
        </h2>
        <p class="admin-dialog-text">
          A one-time link that lets them choose a new password. Anyone with it can use it until it
          expires.
        </p>
        <p v-if="resetBusy" class="muted admin-page__status" role="status">Creating the link…</p>
        <p v-if="resetError" class="form__error" role="alert">{{ resetError }}</p>
        <template v-if="resetLink !== null">
          <label class="field__label" for="admin-reset-url">Reset URL</label>
          <input
            id="admin-reset-url"
            ref="resetInput"
            class="input admin-dialog__url"
            type="text"
            readonly
            :value="resetLink.url"
            data-autofocus
            @focus="selectInput"
          />
          <p class="admin-dialog-text muted">
            Expires {{ absoluteTime(resetLink.expiresAt) }}.
          </p>
          <p v-if="resetCopied" class="form__success" role="status">Copied.</p>
        </template>
        <div class="admin-dialog-actions">
          <button type="button" class="button button--quiet" @click="closeReset">Close</button>
          <button
            v-if="resetLink !== null"
            type="button"
            class="button button--primary"
            @click="copyReset"
          >
            Copy link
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
  max-width: 68ch;
  margin: 6px 0 0;
  font-size: var(--fs-14);
}

.admin-page__search {
  display: flex;
  gap: 10px;
  align-items: center;
}

.admin-page__count {
  flex: none;
  font-size: var(--fs-12);
}

.admin-page__status {
  margin: 0;
  font-size: var(--fs-13);
}

.admin-table-wrap {
  /* Keep the table's absolutely positioned hidden labels inside the scroller. */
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

.user-cell {
  display: flex;
  gap: 8px;
  align-items: center;
  min-width: 170px;
}

.user-cell__text {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.user-cell__name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: var(--fw-600);
}

.user-cell__handle {
  font-size: var(--fs-12);
  color: var(--text-2);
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

.user-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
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

.admin-dialog-body {
  width: min(420px, calc(100vw - 40px));
  padding: 20px;
}

.admin-dialog-body--wide {
  width: min(560px, calc(100vw - 40px));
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

.admin-dialog__url {
  margin-bottom: 6px;
  font-family: var(--font-mono, monospace);
  font-size: var(--fs-12);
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

  .admin-table--actions td.admin-table__actions {
    margin-top: 4px;
    padding-top: 8px;
    border-top: 1px solid var(--line);
    justify-content: flex-end;
  }

  .admin-table--actions td.admin-table__actions::before {
    display: none;
  }

  .admin-action {
    padding: 7px 12px;
    font-size: var(--fs-13);
  }
}
</style>
