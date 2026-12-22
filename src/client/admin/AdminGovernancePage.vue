<script setup lang="ts">
/**
 * Governance settings (`FR-62`, `FR-60`): the six token prices and the daily
 * grant as non-negative integers, loaded from and saved per row through the
 * admin API. A row that fails validation or the request shows its own error
 * and keeps its unsaved value.
 */
import { ref } from "vue";
import {
  adminErrorMessage,
  getGovernanceSettings,
  updateGovernanceSetting,
} from "./api";

interface SettingSpec {
  key: string;
  label: string;
  description: string;
  fallback: number;
}

const SETTINGS: readonly SettingSpec[] = [
  {
    key: "daily_grant",
    label: "Daily grant",
    description:
      "Tokens granted to every active account at UTC midnight. Unspent tokens do not carry over.",
    fallback: 50,
  },
  {
    key: "poll_create_cost",
    label: "Poll creation cost",
    description: "Charged to a member when they start a poll in a group.",
    fallback: 5,
  },
  {
    key: "agent_invoke_cost",
    label: "Agent invocation cost",
    description: "Charged when an agent is invoked.",
    fallback: 5,
  },
  {
    key: "pin_cost",
    label: "Pin cost",
    description: "Charged to pin a message in a conversation.",
    fallback: 5,
  },
  {
    key: "unpin_cost",
    label: "Unpin cost",
    description: "Charged to unpin a pinned message.",
    fallback: 5,
  },
  {
    key: "pin_swap_cost",
    label: "Pin swap cost",
    description:
      "Charged to replace one pinned message with another; the unpin and the pin are one charge.",
    fallback: 5,
  },
];

interface Row extends SettingSpec {
  value: string;
  saved: number;
  saving: boolean;
  error: string | null;
  notice: string | null;
}

function toRow(spec: SettingSpec, value: number): Row {
  return {
    ...spec,
    value: String(value),
    saved: value,
    saving: false,
    error: null,
    notice: null,
  };
}

function initialRows(): Row[] {
  return SETTINGS.map((spec) => toRow(spec, spec.fallback));
}

function parseWholeNumber(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return Number.isSafeInteger(value) ? value : null;
}

function onValueInput(row: Row, event: Event): void {
  const target = event.target;
  row.value = target instanceof HTMLInputElement ? target.value : "";
  row.error = null;
  row.notice = null;
}

const rows = ref<Row[]>(initialRows());
const loading = ref(true);
const pageError = ref<string | null>(null);

function isDirty(row: Row): boolean {
  return row.value.trim() !== String(row.saved);
}

async function load(): Promise<void> {
  loading.value = true;
  pageError.value = null;
  try {
    const settings = await getGovernanceSettings();
    rows.value = SETTINGS.map((spec) => toRow(spec, settings[spec.key] ?? spec.fallback));
  } catch (cause) {
    pageError.value = adminErrorMessage(cause);
  } finally {
    loading.value = false;
  }
}

async function save(row: Row): Promise<void> {
  if (row.saving || !isDirty(row)) return;
  row.error = null;
  row.notice = null;
  const value = parseWholeNumber(row.value);
  if (value === null) {
    row.error = "Enter a whole number of 0 or more.";
    return;
  }
  row.saving = true;
  try {
    const settings = await updateGovernanceSetting(row.key, value);
    const saved = settings[row.key] ?? value;
    row.value = String(saved);
    row.saved = saved;
    row.notice = "Saved.";
  } catch (cause) {
    row.error = adminErrorMessage(cause);
  } finally {
    row.saving = false;
  }
}

void load();
</script>

<template>
  <div class="admin-page">
    <header class="admin-page__header">
      <div>
        <h1 class="admin-page__title">Governance</h1>
        <p class="admin-page__lede muted">
          Token grant and prices. Values are whole numbers of tokens, zero or more.
        </p>
      </div>
      <button type="button" class="button button--quiet" :disabled="loading" @click="load">
        {{ loading ? "Refreshing…" : "Refresh" }}
      </button>
    </header>

    <p v-if="pageError" class="form__error" role="alert">{{ pageError }}</p>

    <div class="governance-list">
      <article v-for="row in rows" :key="row.key" class="governance-row">
        <header class="governance-row__head">
          <h2 class="governance-row__name">{{ row.label }}</h2>
          <p class="governance-row__description muted">{{ row.description }}</p>
        </header>

        <div class="governance-row__fields">
          <label class="governance-field" :for="`gov-${row.key}`">
            <span class="field__label">Tokens</span>
            <input
              :id="`gov-${row.key}`"
              :value="row.value"
              class="input"
              type="number"
              min="0"
              step="1"
              inputmode="numeric"
              autocomplete="off"
              :disabled="row.saving"
              :aria-invalid="row.error ? true : undefined"
              :aria-describedby="row.error ? `gov-${row.key}-error` : undefined"
              @input="onValueInput(row, $event)"
            />
          </label>

          <div class="governance-row__action">
            <button
              type="button"
              class="button button--primary"
              :disabled="!isDirty(row) || row.saving"
              @click="save(row)"
            >
              {{ row.saving ? "Saving…" : "Save" }}
            </button>
          </div>
        </div>

        <p v-if="row.error" :id="`gov-${row.key}-error`" class="governance-row__error" role="alert">
          {{ row.error }}
        </p>
        <p v-if="row.notice" class="governance-row__notice" role="status">{{ row.notice }}</p>
      </article>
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
  max-width: 64ch;
  margin: 6px 0 0;
  font-size: var(--fs-14);
}

.governance-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.governance-row {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 16px;
  border: 1px solid var(--line);
  border-radius: var(--radius-lg);
  background: var(--surface-1);
}

.governance-row__head {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: baseline;
}

.governance-row__name {
  margin: 0;
  font-size: var(--fs-16);
}

.governance-row__description {
  margin: 0;
  font-size: var(--fs-13);
}

.governance-row__fields {
  display: grid;
  grid-template-columns: minmax(0, 180px) auto;
  gap: 10px;
  align-items: end;
}

.governance-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.governance-row__action {
  display: flex;
  align-items: flex-end;
}

.governance-row__error {
  margin: 0;
  padding: 8px 10px;
  border: 1px solid var(--err);
  border-radius: var(--radius-md);
  background: var(--err-soft);
  font-size: var(--fs-12);
}

.governance-row__notice {
  margin: 0;
  font-size: var(--fs-12);
  color: var(--ok);
}

@media (max-width: 800px) {
  .governance-row__fields {
    grid-template-columns: minmax(0, 1fr);
  }

  .governance-row__action {
    justify-content: flex-end;
  }
}
</style>
