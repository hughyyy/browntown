<script setup lang="ts">
/**
 * Invites (`FR-52a`): the invite history with expiry, use and revocation, a
 * create action that shows the one-time URL for copying, and a revoke action
 * for invites that are still live.
 */
import { onBeforeUnmount, onMounted, ref } from "vue";
import { absoluteTime } from "../ui/format";
import { announce } from "../ui/status";
import AdminDialog from "./AdminDialog.vue";
import { adminErrorMessage, createInvite, listAdminInvites, revokeInvite } from "./api";
import { copyText } from "./clipboard";
import type { AdminInvite, CreatedInvite } from "./types";

type InviteState = "active" | "used" | "revoked" | "expired";

const refreshButton = ref<HTMLButtonElement | null>(null);
const invites = ref<AdminInvite[]>([]);
const loading = ref(true);
const loaded = ref(false);
const error = ref<string | null>(null);
const now = ref(Date.now());
let timer = 0;

function stateOf(invite: AdminInvite): InviteState {
  if (invite.revokedAt !== null) return "revoked";
  if (invite.usedAt !== null || invite.usedByHandle !== null) return "used";
  if (invite.expiresAt <= now.value) return "expired";
  return "active";
}

const STATE_LABEL: Record<InviteState, string> = {
  active: "Active",
  used: "Used",
  revoked: "Revoked",
  expired: "Expired",
};

async function load(): Promise<void> {
  loading.value = true;
  error.value = null;
  try {
    invites.value = await listAdminInvites();
    loaded.value = true;
  } catch (cause) {
    error.value = adminErrorMessage(cause);
  } finally {
    loading.value = false;
  }
}

// --- create ---------------------------------------------------------------

const createOpen = ref(false);
const createOpener = ref<HTMLElement | null>(null);
const createBusy = ref(false);
const createError = ref<string | null>(null);
const created = ref<CreatedInvite | null>(null);
const copied = ref(false);
const urlInput = ref<HTMLInputElement | null>(null);

function openCreate(event: MouseEvent): void {
  createOpen.value = true;
  createOpener.value = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
  createBusy.value = true;
  createError.value = null;
  created.value = null;
  copied.value = false;
  void (async () => {
    try {
      created.value = await createInvite();
      await load();
    } catch (cause) {
      createError.value = adminErrorMessage(cause);
    } finally {
      createBusy.value = false;
    }
  })();
}

function closeCreate(): void {
  createOpen.value = false;
  created.value = null;
  createError.value = null;
  copied.value = false;
}

function selectInput(event: Event): void {
  const target = event.target;
  if (target instanceof HTMLInputElement) target.select();
}

async function copyCreated(): Promise<void> {
  const invite = created.value;
  if (invite === null) return;
  const didCopy = await copyText(invite.url, urlInput.value);
  copied.value = didCopy;
  if (didCopy) {
    createError.value = null;
    announce("Invite link copied.");
  } else {
    createError.value = "Copying was blocked. Select the link and copy it.";
  }
}

// --- revoke ---------------------------------------------------------------

const revokeTarget = ref<AdminInvite | null>(null);
const revokeOpener = ref<HTMLElement | null>(null);
const revokeBusy = ref(false);
const revokeError = ref<string | null>(null);

function openRevoke(invite: AdminInvite, event: MouseEvent): void {
  revokeError.value = null;
  revokeTarget.value = invite;
  revokeOpener.value = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
}

function closeRevoke(): void {
  if (revokeBusy.value) return;
  revokeTarget.value = null;
  revokeError.value = null;
}

async function confirmRevoke(): Promise<void> {
  const target = revokeTarget.value;
  if (target === null || revokeBusy.value) return;
  revokeBusy.value = true;
  revokeError.value = null;
  try {
    await revokeInvite(target.id);
    announce("Invite revoked.");
    revokeOpener.value = refreshButton.value;
    await load();
    revokeTarget.value = null;
  } catch (cause) {
    revokeError.value = adminErrorMessage(cause);
  } finally {
    revokeBusy.value = false;
  }
}

onMounted(() => {
  void load();
  timer = window.setInterval(() => {
    now.value = Date.now();
  }, 30_000);
});

onBeforeUnmount(() => {
  clearInterval(timer);
});
</script>

<template>
  <div class="admin-page">
    <header class="admin-page__header">
      <div>
        <h1 class="admin-page__title">Invites</h1>
        <p class="admin-page__lede muted">
          Every invite link, who redeemed it and when it expires. Live invites can be revoked; a
          redeemed or expired link cannot be used again.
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
          Create invite
        </button>
      </div>
    </header>

    <p v-if="error" class="form__error" role="alert">
      {{ error }}
      <button type="button" class="admin-inline-button" @click="load">Retry</button>
    </p>

    <p v-if="loading && !loaded" class="muted admin-page__status" role="status">Loading invites…</p>

    <div v-else class="admin-table-wrap" tabindex="0" role="region" aria-label="Invites table">
      <table class="admin-table admin-table--actions">
        <thead>
          <tr>
            <th scope="col">Invite</th>
            <th scope="col">Created</th>
            <th scope="col">Expires</th>
            <th scope="col">Status</th>
            <th scope="col">Used</th>
            <th scope="col"><span class="visually-hidden">Actions</span></th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="invite in invites" :key="invite.id">
            <td data-label="Invite">
              <span v-if="invite.targetedHandle !== null" class="invite-target">
                For <strong>@{{ invite.targetedHandle }}</strong>
              </span>
              <span v-else class="admin-table__muted">Anyone</span>
            </td>
            <td class="admin-table__muted" data-label="Created">
              {{ absoluteTime(invite.createdAt) }}
            </td>
            <td class="admin-table__muted" data-label="Expires">
              {{ absoluteTime(invite.expiresAt) }}
            </td>
            <td data-label="Status">
              <span class="admin-badge" :data-on="stateOf(invite) === 'active' ? 'yes' : 'no'">
                {{ STATE_LABEL[stateOf(invite)] }}
              </span>
            </td>
            <td class="admin-table__muted" data-label="Used">
              <template v-if="invite.usedByHandle !== null">
                @{{ invite.usedByHandle }}
                <span v-if="invite.usedAt !== null"> · {{ absoluteTime(invite.usedAt) }}</span>
              </template>
              <template v-else>—</template>
            </td>
            <td
              class="admin-table__actions"
              :class="{ 'admin-table__actions--empty': stateOf(invite) !== 'active' }"
              data-label="Actions"
            >
              <div v-if="stateOf(invite) === 'active'" class="invite-actions">
                <button
                  type="button"
                  class="admin-action admin-action--danger"
                  :disabled="revokeBusy"
                  @click="openRevoke(invite, $event)"
                >
                  Revoke
                </button>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
      <p v-if="invites.length === 0" class="admin-page__status muted">No invites yet.</p>
    </div>

    <AdminDialog
      v-if="createOpen"
      labelledby="invite-created-heading"
      :return-focus="createOpener"
      @close="closeCreate"
    >
      <div class="admin-dialog-body admin-dialog-body--wide">
        <h2 id="invite-created-heading" class="admin-dialog-title">Invite created</h2>
        <p v-if="createBusy" class="muted admin-page__status" role="status">Creating the link…</p>
        <p v-if="createError" class="form__error" role="alert">{{ createError }}</p>
        <template v-if="created !== null">
          <p class="admin-dialog-text">
            Send this one-time link to the person. It expires
            {{ absoluteTime(created.expiresAt) }}.
          </p>
          <label class="field__label" for="invite-created-url">Invite URL</label>
          <input
            id="invite-created-url"
            ref="urlInput"
            class="input admin-dialog__url"
            type="text"
            readonly
            :value="created.url"
            data-autofocus
            @focus="selectInput"
          />
          <p v-if="copied" class="form__success" role="status">Copied.</p>
        </template>
        <div class="admin-dialog-actions">
          <button type="button" class="button button--quiet" @click="closeCreate">Close</button>
          <button
            v-if="created !== null"
            type="button"
            class="button button--primary"
            @click="copyCreated"
          >
            Copy link
          </button>
        </div>
      </div>
    </AdminDialog>

    <AdminDialog
      v-if="revokeTarget !== null"
      labelledby="invite-revoke-heading"
      :return-focus="revokeOpener"
      @close="closeRevoke"
    >
      <div class="admin-dialog-body">
        <h2 id="invite-revoke-heading" class="admin-dialog-title">Revoke this invite?</h2>
        <p class="admin-dialog-text">
          The link stops working immediately. Anyone who already redeemed it keeps their account.
        </p>
        <p v-if="revokeError" class="form__error" role="alert">{{ revokeError }}</p>
        <div class="admin-dialog-actions">
          <button type="button" class="button button--quiet" data-autofocus @click="closeRevoke">
            Cancel
          </button>
          <button
            type="button"
            class="button button--danger"
            :disabled="revokeBusy"
            @click="confirmRevoke"
          >
            {{ revokeBusy ? "Revoking…" : "Revoke" }}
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

.invite-target {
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

.invite-actions {
  display: flex;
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

  .admin-table td.admin-table__actions--empty {
    display: none;
  }

  .admin-action {
    padding: 7px 12px;
    font-size: var(--fs-13);
  }
}
</style>
