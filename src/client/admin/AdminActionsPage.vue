<script setup lang="ts">
/**
 * Action catalogue (`FR-59`, `FR-60`, `D-58`, `D-60`): every catalogue row with
 * inline editing of label, description, default cost and enabled state. Rows
 * save individually through the admin API and keep their own error/notice.
 */
import { ref } from "vue";
import type { ActionDefinition } from "../../shared/types";
import { adminErrorMessage, listAdminActions, updateAdminAction } from "./api";

interface Row {
  id: number;
  kind: string;
  label: string;
  description: string;
  defaultCost: string;
  enabled: boolean;
  parameters: ActionDefinition["parameters"];
  saved: { label: string; description: string; defaultCost: number; enabled: boolean };
  saving: boolean;
  error: string | null;
  notice: string | null;
}

function toRow(action: ActionDefinition): Row {
  const description = action.description ?? "";
  return {
    id: action.id,
    kind: action.kind,
    label: action.label,
    description,
    defaultCost: String(action.defaultCost),
    enabled: action.enabled,
    parameters: action.parameters,
    saved: {
      label: action.label,
      description,
      defaultCost: action.defaultCost,
      enabled: action.enabled,
    },
    saving: false,
    error: null,
    notice: null,
  };
}

function parseWholeNumber(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return Number.isSafeInteger(value) ? value : null;
}

function isDirty(row: Row): boolean {
  return (
    row.label.trim() !== row.saved.label ||
    row.description.trim() !== row.saved.description ||
    row.defaultCost.trim() !== String(row.saved.defaultCost) ||
    row.enabled !== row.saved.enabled
  );
}

function parameterSummary(row: Row): string {
  if (row.parameters.length === 0) return "No parameters";
  return row.parameters
    .map((parameter) => `${parameter.name}: ${parameter.type}`)
    .join(", ");
}

const rows = ref<Row[]>([]);
const loading = ref(true);
const loaded = ref(false);
const pageError = ref<string | null>(null);

async function load(): Promise<void> {
  loading.value = true;
  pageError.value = null;
  try {
    const actions = await listAdminActions();
    rows.value = actions.map(toRow);
    loaded.value = true;
  } catch (cause) {
    pageError.value = adminErrorMessage(cause);
  } finally {
    loading.value = false;
  }
}

async function save(row: Row): Promise<void> {
  if (row.saving) return;
  row.error = null;
  row.notice = null;
  const label = row.label.trim();
  if (label === "") {
    row.error = "Enter an action label.";
    return;
  }
  const defaultCost = parseWholeNumber(row.defaultCost);
  if (defaultCost === null) {
    row.error = "Enter a whole number of tokens, zero or more.";
    return;
  }
  const description = row.description.trim() === "" ? null : row.description.trim();
  row.saving = true;
  try {
    const updated = await updateAdminAction(row.id, {
      label,
      description,
      defaultCost,
      enabled: row.enabled,
    });
    const next = toRow(updated);
    next.notice = "Saved.";
    const index = rows.value.findIndex((candidate) => candidate.id === row.id);
    if (index >= 0) rows.value[index] = next;
    else row.saving = false;
  } catch (cause) {
    row.error = adminErrorMessage(cause);
    row.saving = false;
  }
}

void load();
</script>

<template>
  <div class="admin-page">
    <header class="admin-page__header">
      <div>
        <h1 class="admin-page__title">Actions</h1>
        <p class="admin-page__lede muted">
          The catalogue members can propose in a group. The default cost is charged to the
          proposer in tokens; disabled actions are hidden from the member catalogue.
        </p>
      </div>
      <button type="button" class="button button--quiet" :disabled="loading" @click="load">
        {{ loading ? "Refreshing…" : "Refresh" }}
      </button>
    </header>

    <p v-if="pageError" class="form__error" role="alert">{{ pageError }}</p>

    <p v-if="loading && !loaded" class="muted admin-page__status" role="status">
      Loading actions…
    </p>
    <p v-else-if="loaded && rows.length === 0" class="muted admin-page__status">
      The action catalogue is empty.
    </p>

    <div v-else class="action-list">
      <article v-for="row in rows" :key="row.id" class="action-row">
        <header class="action-row__head">
          <h2 class="action-row__name">
            <code>{{ row.kind }}</code>
          </h2>
          <p class="action-row__parameters muted">{{ parameterSummary(row) }}</p>
        </header>

        <div class="action-row__grid">
          <label class="action-field" :for="`action-${row.id}-label`">
            <span class="field__label">Label</span>
            <input
              :id="`action-${row.id}-label`"
              v-model="row.label"
              class="input"
              type="text"
              autocomplete="off"
              :disabled="row.saving"
              :aria-invalid="row.error ? true : undefined"
              :aria-describedby="row.error ? `action-${row.id}-error` : undefined"
            />
          </label>

          <label class="action-field" :for="`action-${row.id}-description`">
            <span class="field__label">Description</span>
            <input
              :id="`action-${row.id}-description`"
              v-model="row.description"
              class="input"
              type="text"
              autocomplete="off"
              :disabled="row.saving"
            />
          </label>

          <label class="action-field" :for="`action-${row.id}-cost`">
            <span class="field__label">Default cost</span>
            <input
              :id="`action-${row.id}-cost`"
              v-model="row.defaultCost"
              class="input"
              type="number"
              min="0"
              step="1"
              inputmode="numeric"
              autocomplete="off"
              :disabled="row.saving"
            />
          </label>

          <label class="action-toggle" :for="`action-${row.id}-enabled`">
            <input
              :id="`action-${row.id}-enabled`"
              v-model="row.enabled"
              type="checkbox"
              :disabled="row.saving"
            />
            <span>Enabled</span>
          </label>

          <div class="action-row__action">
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

        <p
          v-if="row.error"
          :id="`action-${row.id}-error`"
          class="action-row__error"
          role="alert"
        >
          {{ row.error }}
        </p>
        <p v-if="row.notice" class="action-row__notice" role="status">{{ row.notice }}</p>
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

.admin-page__status {
  margin: 0;
  font-size: var(--fs-14);
}

.action-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.action-row {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 16px;
  border: 1px solid var(--line);
  border-radius: var(--radius-lg);
  background: var(--surface-1);
}

.action-row__head {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: baseline;
  justify-content: space-between;
}

.action-row__name {
  margin: 0;
  font-size: var(--fs-16);
}

.action-row__parameters {
  margin: 0;
  font-size: var(--fs-12);
}

.action-row__grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1.4fr) 130px auto auto;
  gap: 10px;
  align-items: end;
}

.action-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.action-toggle {
  display: flex;
  gap: 6px;
  align-items: center;
  padding-bottom: 8px;
  font-size: var(--fs-14);
  white-space: nowrap;
}

.action-row__action {
  display: flex;
  align-items: flex-end;
}

.action-row__error {
  margin: 0;
  padding: 8px 10px;
  border: 1px solid var(--err);
  border-radius: var(--radius-md);
  background: var(--err-soft);
  font-size: var(--fs-12);
}

.action-row__notice {
  margin: 0;
  font-size: var(--fs-12);
  color: var(--ok);
}

@media (max-width: 900px) {
  .action-row__grid {
    grid-template-columns: minmax(0, 1fr);
  }

  .action-toggle {
    padding-bottom: 0;
  }

  .action-row__action {
    justify-content: flex-end;
  }
}
</style>
