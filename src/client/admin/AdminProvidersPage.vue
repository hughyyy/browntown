<script setup lang="ts">
/**
 * Provider tokens (`FR-52a`, `D-44`, `D-50`): one card per provider with the
 * configured/absent state, the last four characters, the update time, and a
 * write-only password field. The server never returns a token; removing one is
 * immediate and the card falls back to “Not configured”.
 */
import { reactive, ref } from "vue";
import type { ProviderName, ProviderStatus } from "../../shared/types";
import {
  PROVIDER_LABELS,
  PROVIDER_ORDER,
  adminErrorMessage,
  formatUpdatedAt,
  listProviders,
  removeProviderToken,
  setProviderToken,
} from "./api";

const statuses = reactive<Record<ProviderName, ProviderStatus>>(
  Object.fromEntries(
    PROVIDER_ORDER.map((provider) => [
      provider,
      { provider, configured: false, updatedAt: null, last4: null } satisfies ProviderStatus,
    ]),
  ) as Record<ProviderName, ProviderStatus>,
);
const tokens = reactive<Record<ProviderName, string>>(
  Object.fromEntries(PROVIDER_ORDER.map((provider) => [provider, ""])) as Record<
    ProviderName,
    string
  >,
);
const busy = reactive<Record<ProviderName, "save" | "remove" | null>>(
  Object.fromEntries(PROVIDER_ORDER.map((provider) => [provider, null])) as Record<
    ProviderName,
    "save" | "remove" | null
  >,
);
const errors = reactive<Record<ProviderName, string | null>>(
  Object.fromEntries(PROVIDER_ORDER.map((provider) => [provider, null])) as Record<
    ProviderName,
    string | null
  >,
);
const notices = reactive<Record<ProviderName, string | null>>(
  Object.fromEntries(PROVIDER_ORDER.map((provider) => [provider, null])) as Record<
    ProviderName,
    string | null
  >,
);

const loading = ref(true);
const pageError = ref<string | null>(null);

async function load(): Promise<void> {
  loading.value = true;
  pageError.value = null;
  try {
    const list = await listProviders();
    for (const status of list) statuses[status.provider] = status;
  } catch (cause) {
    pageError.value = adminErrorMessage(cause);
  } finally {
    loading.value = false;
  }
}

async function save(provider: ProviderName): Promise<void> {
  const token = tokens[provider].trim();
  errors[provider] = null;
  notices[provider] = null;
  if (token === "") {
    errors[provider] = "Paste a token first.";
    return;
  }
  busy[provider] = "save";
  try {
    statuses[provider] = await setProviderToken(provider, token);
    tokens[provider] = "";
    notices[provider] = "Token saved.";
  } catch (cause) {
    errors[provider] = adminErrorMessage(cause);
  } finally {
    busy[provider] = null;
  }
}

async function remove(provider: ProviderName): Promise<void> {
  errors[provider] = null;
  notices[provider] = null;
  busy[provider] = "remove";
  try {
    await removeProviderToken(provider);
    statuses[provider] = { provider, configured: false, updatedAt: null, last4: null };
    tokens[provider] = "";
    notices[provider] = "Token removed.";
  } catch (cause) {
    errors[provider] = adminErrorMessage(cause);
  } finally {
    busy[provider] = null;
  }
}

void load();
</script>

<template>
  <div class="admin-page">
    <header class="admin-page__header">
      <div>
        <h1 class="admin-page__title">Providers</h1>
        <p class="admin-page__lede muted">
          Tokens are encrypted at rest and never shown again. Entering a new token replaces the old
          one; removing a token leaves the provider unconfigured.
        </p>
      </div>
      <button type="button" class="button button--quiet" :disabled="loading" @click="load">
        {{ loading ? "Refreshing…" : "Refresh" }}
      </button>
    </header>

    <p v-if="pageError" class="form__error" role="alert">{{ pageError }}</p>

    <div class="provider-grid">
      <article v-for="provider in PROVIDER_ORDER" :key="provider" class="provider-card">
        <header class="provider-card__head">
          <h2 class="provider-card__name">{{ PROVIDER_LABELS[provider] }}</h2>
          <span
            class="provider-card__state"
            :data-on="statuses[provider].configured ? 'yes' : 'no'"
          >
            {{ statuses[provider].configured ? "Configured" : "Not configured" }}
          </span>
        </header>

        <p class="provider-card__meta muted">
          <template v-if="statuses[provider].configured">
            <span v-if="statuses[provider].last4 !== null">
              Token ends in <strong>•••• {{ statuses[provider].last4 }}</strong>
            </span>
            <span v-else>Token stored; the last four cannot be read.</span>
            <span v-if="statuses[provider].updatedAt !== null">
              · Updated {{ formatUpdatedAt(statuses[provider].updatedAt) }}
            </span>
          </template>
          <template v-else>No token stored.</template>
        </p>

        <form class="provider-card__form" @submit.prevent="save(provider)">
          <label class="field__label" :for="`provider-token-${provider}`">New token</label>
          <input
            :id="`provider-token-${provider}`"
            v-model="tokens[provider]"
            class="input"
            type="password"
            name="token"
            autocomplete="new-password"
            :placeholder="statuses[provider].configured ? 'Replace the stored token' : 'Paste the token'"
            :disabled="busy[provider] !== null"
          />
          <div class="provider-card__actions">
            <button
              type="submit"
              class="button button--primary"
              :disabled="busy[provider] !== null || tokens[provider].trim() === ''"
            >
              {{ busy[provider] === "save" ? "Saving…" : "Save" }}
            </button>
            <button
              v-if="statuses[provider].configured"
              type="button"
              class="button button--danger"
              :disabled="busy[provider] !== null"
              @click="remove(provider)"
            >
              {{ busy[provider] === "remove" ? "Removing…" : "Remove" }}
            </button>
          </div>
        </form>

        <p v-if="errors[provider]" class="provider-card__error" role="alert">
          {{ errors[provider] }}
        </p>
        <p v-if="notices[provider]" class="provider-card__notice" role="status">
          {{ notices[provider] }}
        </p>
      </article>
    </div>
  </div>
</template>

<style scoped>
.admin-page {
  display: flex;
  flex-direction: column;
  gap: 20px;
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

.provider-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
  gap: 12px;
}

.provider-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 16px;
  border: 1px solid var(--line);
  border-radius: var(--radius-lg);
  background: var(--surface-1);
}

.provider-card__head {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
  justify-content: space-between;
}

.provider-card__name {
  margin: 0;
  font-size: var(--fs-16);
}

.provider-card__state {
  padding: 1px 8px;
  border: 1px solid var(--line);
  border-radius: var(--radius-pill);
  font-size: var(--fs-12);
  color: var(--text-2);
}

.provider-card__state[data-on="yes"] {
  border-color: var(--ok);
  color: var(--text);
  background: var(--ok-soft);
}

.provider-card__meta {
  min-height: 2.8em;
  margin: 0;
  font-size: var(--fs-12);
  line-height: 1.4;
}

.provider-card__form {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 4px;
}

.provider-card__actions {
  display: flex;
  gap: 8px;
  justify-content: flex-end;
}

.provider-card__error {
  margin: 0;
  padding: 8px 10px;
  border: 1px solid var(--err);
  border-radius: var(--radius-md);
  background: var(--err-soft);
  font-size: var(--fs-12);
}

.provider-card__notice {
  margin: 0;
  font-size: var(--fs-12);
  color: var(--ok);
}
</style>
