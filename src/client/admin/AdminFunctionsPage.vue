<script setup lang="ts">
/**
 * Function routing (`FR-52a`, `D-44`): five rows — transcription, agents, TTS,
 * GIFs and web search — each with provider, model and voice. `local` is offered
 * only where the box can run the function itself; a stored value outside that
 * set stays selectable so a row can never silently change provider.
 */
import { computed, ref } from "vue";
import type { FunctionName, FunctionSetting } from "../../shared/types";
import {
  FUNCTION_DEFAULTS,
  FUNCTION_LABELS,
  FUNCTION_ORDER,
  LOCAL_FUNCTIONS,
  adminErrorMessage,
  listFunctions,
  providerLabel,
  providerOptions,
  setFunction,
  type FunctionProvider,
} from "./api";

interface Row {
  function: FunctionName;
  provider: FunctionProvider;
  model: string;
  voice: string;
  saved: { provider: FunctionProvider; model: string; voice: string };
  saving: boolean;
  error: string | null;
  notice: string | null;
}

function toRow(setting: FunctionSetting): Row {
  const model = setting.model ?? "";
  const voice = setting.voice ?? "";
  return {
    function: setting.function,
    provider: setting.provider,
    model,
    voice,
    saved: { provider: setting.provider, model, voice },
    saving: false,
    error: null,
    notice: null,
  };
}

function defaultRows(): Row[] {
  return FUNCTION_ORDER.map((fn) => toRow(FUNCTION_DEFAULTS[fn]));
}

const rows = ref<Row[]>(defaultRows());
const loading = ref(true);
const pageError = ref<string | null>(null);

const localNote = computed(() =>
  LOCAL_FUNCTIONS.map((fn) => FUNCTION_LABELS[fn].name).join(" and "),
);

function optionsFor(row: Row): FunctionProvider[] {
  return providerOptions(row.function, row.provider);
}

function isDirty(row: Row): boolean {
  return (
    row.provider !== row.saved.provider ||
    row.model !== row.saved.model ||
    row.voice !== row.saved.voice
  );
}

async function load(): Promise<void> {
  loading.value = true;
  pageError.value = null;
  try {
    const settings = await listFunctions();
    rows.value = FUNCTION_ORDER.map((fn) =>
      toRow(settings.find((setting) => setting.function === fn) ?? FUNCTION_DEFAULTS[fn]),
    );
  } catch (cause) {
    pageError.value = adminErrorMessage(cause);
    if (rows.value.length === 0) rows.value = defaultRows();
  } finally {
    loading.value = false;
  }
}

async function save(row: Row): Promise<void> {
  if (!isDirty(row) || row.saving) return;
  row.saving = true;
  row.error = null;
  row.notice = null;
  const model = row.model.trim() === "" ? null : row.model.trim();
  const voice = row.voice.trim() === "" ? null : row.voice.trim();
  try {
    const updated = await setFunction({
      function: row.function,
      provider: row.provider,
      model,
      voice,
    });
    row.provider = updated.provider;
    row.model = updated.model ?? "";
    row.voice = updated.voice ?? "";
    row.saved = { provider: updated.provider, model: row.model, voice: row.voice };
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
        <h1 class="admin-page__title">Functions</h1>
        <p class="admin-page__lede muted">
          Which provider, model and voice serve each product function. Empty model or voice fields
          use the provider's default.
        </p>
      </div>
      <button type="button" class="button button--quiet" :disabled="loading" @click="load">
        {{ loading ? "Refreshing…" : "Refresh" }}
      </button>
    </header>

    <p v-if="pageError" class="form__error" role="alert">{{ pageError }}</p>

    <p class="admin-page__hint muted">
      <strong>Local</strong> means the box runs the function itself; it is available for
      {{ localNote }} only.
    </p>

    <div class="function-list">
      <article v-for="row in rows" :key="row.function" class="function-row">
        <header class="function-row__head">
          <h2 class="function-row__name">{{ FUNCTION_LABELS[row.function].name }}</h2>
          <p class="function-row__description muted">
            {{ FUNCTION_LABELS[row.function].description }}
          </p>
        </header>

        <div class="function-row__fields">
          <label class="function-field" :for="`fn-${row.function}-provider`">
            <span class="field__label">Provider</span>
            <select
              :id="`fn-${row.function}-provider`"
              v-model="row.provider"
              class="select"
              :disabled="row.saving"
            >
              <option v-for="option in optionsFor(row)" :key="option" :value="option">
                {{ providerLabel(option) }}
              </option>
            </select>
          </label>

          <label class="function-field" :for="`fn-${row.function}-model`">
            <span class="field__label">Model</span>
            <input
              :id="`fn-${row.function}-model`"
              v-model="row.model"
              class="input"
              type="text"
              autocomplete="off"
              placeholder="Provider default"
              :disabled="row.saving"
            />
          </label>

          <label class="function-field" :for="`fn-${row.function}-voice`">
            <span class="field__label">Voice</span>
            <input
              :id="`fn-${row.function}-voice`"
              v-model="row.voice"
              class="input"
              type="text"
              autocomplete="off"
              placeholder="Optional"
              :disabled="row.saving"
            />
          </label>

          <div class="function-row__action">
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

        <p v-if="row.error" class="function-row__error" role="alert">{{ row.error }}</p>
        <p v-if="row.notice" class="function-row__notice" role="status">{{ row.notice }}</p>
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

.admin-page__hint {
  margin: 0;
  font-size: var(--fs-12);
}

.function-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.function-row {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 16px;
  border: 1px solid var(--line);
  border-radius: var(--radius-lg);
  background: var(--surface-1);
}

.function-row__head {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: baseline;
}

.function-row__name {
  margin: 0;
  font-size: var(--fs-16);
}

.function-row__description {
  margin: 0;
  font-size: var(--fs-13);
}

.function-row__fields {
  display: grid;
  grid-template-columns: 1.1fr 1.4fr 1.1fr auto;
  gap: 10px;
  align-items: end;
}

.function-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.function-row__action {
  display: flex;
  align-items: flex-end;
}

.function-row__error {
  margin: 0;
  padding: 8px 10px;
  border: 1px solid var(--err);
  border-radius: var(--radius-md);
  background: var(--err-soft);
  font-size: var(--fs-12);
}

.function-row__notice {
  margin: 0;
  font-size: var(--fs-12);
  color: var(--ok);
}

@media (max-width: 800px) {
  .function-row__fields {
    grid-template-columns: minmax(0, 1fr);
  }

  .function-row__action {
    justify-content: flex-end;
  }
}
</style>
