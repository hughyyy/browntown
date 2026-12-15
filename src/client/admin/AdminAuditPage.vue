<script setup lang="ts">
/**
 * Audit (`FR-52a`): the admin-action log, newest first, with actor, action,
 * target, IP and time. Older pages use the API's `before` cursor: the `at`
 * timestamp of the last entry on the current page.
 */
import { ref } from "vue";
import { absoluteTime } from "../ui/format";
import { adminErrorMessage, listAudit } from "./api";
import type { AdminAuditEntry } from "./types";

const PAGE_SIZE = 50;

const entries = ref<AdminAuditEntry[]>([]);
const loading = ref(true);
const loaded = ref(false);
const loadingMore = ref(false);
const hasMore = ref(false);
const error = ref<string | null>(null);

function byNewest(a: AdminAuditEntry, b: AdminAuditEntry): number {
  if (a.at === null && b.at === null) return 0;
  if (a.at === null) return 1;
  if (b.at === null) return -1;
  return b.at - a.at;
}

async function load(): Promise<void> {
  loading.value = true;
  error.value = null;
  try {
    const page = await listAudit(PAGE_SIZE);
    entries.value = [...page].sort(byNewest);
    hasMore.value = page.length >= PAGE_SIZE;
    loaded.value = true;
  } catch (cause) {
    error.value = adminErrorMessage(cause);
  } finally {
    loading.value = false;
  }
}

// The API's `before` cursor is the `at` timestamp of the last row on the page.
function cursorOf(entry: AdminAuditEntry): number | null {
  return entry.at;
}

async function loadMore(): Promise<void> {
  const last = entries.value[entries.value.length - 1];
  if (last === undefined || loadingMore.value) return;
  const before = cursorOf(last);
  if (before === null) return;
  loadingMore.value = true;
  error.value = null;
  try {
    const page = await listAudit(PAGE_SIZE, before);
    const fresh = page.filter(
      (entry) =>
        !entries.value.some(
          (known) => known.id === entry.id && known.at === entry.at && known.action === entry.action,
        ),
    );
    entries.value = [...entries.value, ...fresh.sort(byNewest)];
    hasMore.value = page.length >= PAGE_SIZE;
  } catch (cause) {
    error.value = adminErrorMessage(cause);
  } finally {
    loadingMore.value = false;
  }
}

function actorLabel(entry: AdminAuditEntry): string {
  if (entry.actor === null) return "System";
  if (entry.actor.startsWith("@")) return entry.actor;
  return entry.actor.toLowerCase() === "system" ? "System" : `@${entry.actor}`;
}

void load();
</script>

<template>
  <div class="admin-page">
    <header class="admin-page__header">
      <div>
        <h1 class="admin-page__title">Audit</h1>
        <p class="admin-page__lede muted">
          Admin actions, newest first. The log records what changed and who changed it; tokens and
          message bodies are never included.
        </p>
      </div>
      <button type="button" class="button button--quiet" :disabled="loading" @click="load">
        {{ loading ? "Refreshing…" : "Refresh" }}
      </button>
    </header>

    <p v-if="error" class="form__error" role="alert">
      {{ error }}
      <button type="button" class="admin-inline-button" @click="load">Retry</button>
    </p>

    <p v-if="loading && !loaded" class="muted admin-page__status" role="status">Loading audit…</p>

    <div v-else class="admin-table-wrap" tabindex="0" role="region" aria-label="Audit entries">
      <table class="admin-table">
        <thead>
          <tr>
            <th scope="col">Time</th>
            <th scope="col">Actor</th>
            <th scope="col">Action</th>
            <th scope="col">Target</th>
            <th scope="col">IP</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(entry, index) in entries" :key="`${entry.id ?? 'at'}-${entry.at ?? index}-${index}`">
            <td class="admin-table__muted" data-label="Time">
              {{ entry.at === null ? "—" : absoluteTime(entry.at) }}
            </td>
            <td data-label="Actor">{{ actorLabel(entry) }}</td>
            <td class="audit-action" data-label="Action">{{ entry.action }}</td>
            <td class="admin-table__muted" data-label="Target">{{ entry.target ?? "—" }}</td>
            <td data-label="IP">
              <code class="audit-ip">{{ entry.ip ?? "—" }}</code>
            </td>
          </tr>
        </tbody>
      </table>
      <p v-if="entries.length === 0" class="admin-page__status muted">No audit entries yet.</p>
    </div>

    <div v-if="hasMore" class="admin-page__more">
      <button type="button" class="button button--quiet" :disabled="loadingMore" @click="loadMore">
        {{ loadingMore ? "Loading…" : "Load older entries" }}
      </button>
    </div>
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
  max-width: 70ch;
  margin: 6px 0 0;
  font-size: var(--fs-14);
}

.admin-page__status {
  margin: 0;
  font-size: var(--fs-13);
}

.admin-page__more {
  display: flex;
  justify-content: center;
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
  vertical-align: top;
}

.admin-table__muted {
  color: var(--text-2);
}

.audit-action {
  font-family: var(--font-mono, monospace);
  font-size: var(--fs-12);
  overflow-wrap: anywhere;
}

.audit-ip {
  font-family: var(--font-mono, monospace);
  font-size: var(--fs-12);
  white-space: nowrap;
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

  .admin-table td:last-child {
    word-break: break-word;
  }
}
</style>
