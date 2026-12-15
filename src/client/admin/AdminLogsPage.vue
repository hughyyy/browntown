<script setup lang="ts">
/**
 * Logs (`FR-52a`): a read-only, monospace view of the server's recent log
 * lines, with a client-side level filter and a refresh. The API returns the
 * lines; nothing here writes or acknowledges them.
 */
import { computed, nextTick, ref, watch } from "vue";
import { adminErrorMessage, listLogs } from "./api";
import type { AdminLogEntry } from "./types";

const LIMIT = 500;
const LEVELS = ["all", "trace", "debug", "info", "warn", "error", "fatal"] as const;
type LevelFilter = (typeof LEVELS)[number];

const entries = ref<AdminLogEntry[]>([]);
const logView = ref<HTMLPreElement | null>(null);
const level = ref<LevelFilter>("all");
const loading = ref(true);
const loaded = ref(false);
const error = ref<string | null>(null);

const logClock = new Intl.DateTimeFormat(undefined, {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});

const visible = computed(() =>
  level.value === "all"
    ? entries.value
    : entries.value.filter((entry) => entry.level === level.value),
);

const logText = computed(() =>
  visible.value
    .map((entry) => {
      const time = entry.at === null ? "--:--:--" : logClock.format(entry.at);
      return `${time} ${entry.level.toUpperCase().padEnd(5)} ${entry.message}`;
    })
    .join("\n"),
);

async function scrollToLatest(): Promise<void> {
  await nextTick();
  const element = logView.value;
  if (element !== null) element.scrollTop = element.scrollHeight;
}

async function load(): Promise<void> {
  loading.value = true;
  error.value = null;
  try {
    entries.value = await listLogs(LIMIT);
    loaded.value = true;
  } catch (cause) {
    error.value = adminErrorMessage(cause);
  } finally {
    loading.value = false;
  }
  await scrollToLatest();
}

watch(level, () => {
  void scrollToLatest();
});

void load();
</script>

<template>
  <div class="admin-page">
    <header class="admin-page__header">
      <div>
        <h1 class="admin-page__title">Logs</h1>
        <p class="admin-page__lede muted">
          The server's recent log lines, newest last as written. Filter by level; refresh to fetch
          the latest {{ LIMIT }}.
        </p>
      </div>
      <button type="button" class="button button--quiet" :disabled="loading" @click="load">
        {{ loading ? "Refreshing…" : "Refresh" }}
      </button>
    </header>

    <div class="logs-toolbar">
      <label class="logs-filter">
        <span class="field__label">Level</span>
        <select v-model="level" class="select">
          <option v-for="option in LEVELS" :key="option" :value="option">
            {{ option === "all" ? "All levels" : option.charAt(0).toUpperCase() + option.slice(1) }}
          </option>
        </select>
      </label>
      <span class="logs-count muted" role="status">
        {{ visible.length }} {{ visible.length === 1 ? "line" : "lines" }}
      </span>
    </div>

    <p v-if="error" class="form__error" role="alert">
      {{ error }}
      <button type="button" class="admin-inline-button" @click="load">Retry</button>
    </p>

    <p v-if="loading && !loaded" class="muted admin-page__status" role="status">Loading logs…</p>
    <pre v-else ref="logView" class="logs-view" tabindex="0" aria-label="Server log lines">{{ logText }}</pre>
    <p v-if="loaded && visible.length === 0" class="admin-page__status muted">
      No log lines at this level.
    </p>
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

.logs-toolbar {
  display: flex;
  gap: 12px;
  align-items: flex-end;
}

.logs-filter {
  display: flex;
  flex-direction: column;
  gap: 4px;
  width: 180px;
}

.logs-count {
  margin-left: auto;
  font-size: var(--fs-12);
}

.logs-view {
  margin: 0;
  padding: 14px;
  border: 1px solid var(--line);
  border-radius: var(--radius-lg);
  background: var(--surface-1);
  color: var(--text);
  font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);
  font-size: var(--fs-12);
  line-height: 1.5;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  overflow: auto;
  max-height: max(220px, calc(100vh - 430px));
  tab-size: 2;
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
</style>
