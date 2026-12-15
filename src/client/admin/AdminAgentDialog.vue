<script setup lang="ts">
/**
 * Agent create/edit form (`FR-52`, `D-44`): identity plus every `agent_configs`
 * field, including the three tools, both visibility flags and the run limits.
 * The handle is immutable after creation; the parent owns the API call.
 */
import { ref } from "vue";
import type { ProviderName } from "../../shared/types";
import AdminDialog from "./AdminDialog.vue";
import { PROVIDER_LABELS, PROVIDER_ORDER } from "./api";
import type { AdminAgent, AgentDraft, AgentTool } from "./types";

const props = defineProps<{
  mode: "create" | "edit";
  agent: AdminAgent | null;
  busy: boolean;
  error: string | null;
  returnFocus?: HTMLElement | null;
}>();

const emit = defineEmits<{
  close: [];
  submit: [draft: AgentDraft];
}>();

const TOOLS: readonly { id: AgentTool; name: string; description: string }[] = [
  {
    id: "read_conversation",
    name: "Read conversation",
    description: "The last messages and declared transcripts, up to the context limit.",
  },
  {
    id: "search_conversation",
    name: "Search conversation",
    description: "Keyword search over this conversation only.",
  },
  {
    id: "web_search",
    name: "Web search",
    description: "Search the web through the configured provider.",
  },
];

const config = props.agent?.config;
const handle = ref(props.agent?.handle ?? "");
const displayName = ref(props.agent?.displayName ?? "");
const provider = ref<ProviderName>(config?.provider ?? "xai");
const model = ref(config?.model ?? "");
const systemPrompt = ref(config?.systemPrompt ?? "");
const contextLimit = ref(config?.contextLimit ?? 20);
const tools = ref<AgentTool[]>(config === undefined ? ["read_conversation"] : [...config.tools]);
const maxToolCalls = ref(config?.maxToolCalls ?? 2);
const timeoutMs = ref(config?.timeoutMs ?? 60_000);
const maxOutputTokens = ref(config?.maxOutputTokens ?? 800);
const isPublic = ref(config?.isPublic ?? true);
const enabled = ref(config?.enabled ?? true);
const form = ref<HTMLFormElement | null>(null);

function cleanHandle(value: string): string {
  return value.trim().toLowerCase().replace(/^@/, "");
}

function submit(): void {
  if (props.busy) return;
  if (form.value !== null && !form.value.reportValidity()) return;
  emit("submit", {
    handle: cleanHandle(handle.value),
    displayName: displayName.value.trim(),
    provider: provider.value,
    model: model.value.trim(),
    systemPrompt: systemPrompt.value,
    contextLimit: contextLimit.value,
    tools: [...tools.value],
    maxToolCalls: maxToolCalls.value,
    timeoutMs: timeoutMs.value,
    maxOutputTokens: maxOutputTokens.value,
    isPublic: isPublic.value,
    enabled: enabled.value,
  });
}

function seconds(value: number): string {
  if (!Number.isFinite(value)) return "—";
  return `${Math.round(value / 1000)} s`;
}
</script>

<template>
  <AdminDialog
    :labelledby="mode === 'create' ? 'agent-create-heading' : 'agent-edit-heading'"
    :return-focus="returnFocus"
    @close="emit('close')"
  >
    <form ref="form" class="agent-form" novalidate @submit.prevent="submit">
      <header class="agent-form__head">
        <h2 :id="mode === 'create' ? 'agent-create-heading' : 'agent-edit-heading'" class="agent-form__title">
          {{ mode === "create" ? "New agent" : `Edit @${agent?.handle ?? ""}` }}
        </h2>
        <p class="agent-form__lede muted">
          An agent is a directory contact with no login and no presence. It answers when mentioned
          in a conversation it belongs to.
        </p>
      </header>

      <p v-if="error" class="form__error" role="alert">{{ error }}</p>

      <div class="agent-form__grid">
        <label class="agent-field" for="agent-handle">
          <span class="field__label">Handle</span>
          <input
            v-if="mode === 'create'"
            id="agent-handle"
            v-model="handle"
            class="input"
            type="text"
            required
            maxlength="32"
            pattern="[a-zA-Z0-9_]{3,32}"
            autocomplete="off"
            spellcheck="false"
            placeholder="scout"
            :disabled="busy"
            data-autofocus
          />
          <input
            v-else
            id="agent-handle"
            class="input"
            type="text"
            :value="agent?.handle ?? ''"
            readonly
            disabled
          />
          <span class="field__hint">
            {{ mode === "create" ? "3–32 lowercase letters, digits or underscores. Permanent." : "The handle is permanent." }}
          </span>
        </label>

        <label class="agent-field" for="agent-display-name">
          <span class="field__label">Display name</span>
          <input
            id="agent-display-name"
            v-model="displayName"
            class="input"
            type="text"
            required
            maxlength="32"
            autocomplete="off"
            placeholder="Scout"
            :disabled="busy"
            :data-autofocus="mode === 'edit' ? true : undefined"
          />
        </label>
      </div>

      <div class="agent-form__grid">
        <label class="agent-field" for="agent-provider">
          <span class="field__label">Provider</span>
          <select id="agent-provider" v-model="provider" class="select" :disabled="busy">
            <option v-for="option in PROVIDER_ORDER" :key="option" :value="option">
              {{ PROVIDER_LABELS[option] }}
            </option>
          </select>
        </label>

        <label class="agent-field" for="agent-model">
          <span class="field__label">Model</span>
          <input
            id="agent-model"
            v-model="model"
            class="input"
            type="text"
            required
            maxlength="200"
            autocomplete="off"
            spellcheck="false"
            placeholder="Provider model id"
            :disabled="busy"
          />
        </label>
      </div>

      <label class="agent-field" for="agent-system-prompt">
        <span class="field__label">System prompt</span>
        <textarea
          id="agent-system-prompt"
          v-model="systemPrompt"
          class="textarea agent-form__prompt"
          required
          maxlength="20000"
          rows="4"
          placeholder="How the agent should behave, what it knows and what it must not do."
          :disabled="busy"
        ></textarea>
        <span class="field__hint">{{ systemPrompt.length.toLocaleString() }} / 20,000 characters</span>
      </label>

      <fieldset class="agent-form__tools" :disabled="busy">
        <legend class="field__label">Tools</legend>
        <label v-for="tool in TOOLS" :key="tool.id" class="agent-check">
          <input v-model="tools" type="checkbox" :value="tool.id" />
          <span class="agent-check__text">
            <span class="agent-check__name">{{ tool.name }}</span>
            <span class="agent-check__description muted">{{ tool.description }}</span>
          </span>
        </label>
      </fieldset>

      <div class="agent-form__grid agent-form__grid--four">
        <label class="agent-field" for="agent-context-limit">
          <span class="field__label">Context limit</span>
          <input
            id="agent-context-limit"
            v-model.number="contextLimit"
            class="input"
            type="number"
            min="1"
            max="200"
            step="1"
            required
            :disabled="busy"
          />
          <span class="field__hint">Messages</span>
        </label>

        <label class="agent-field" for="agent-max-tool-calls">
          <span class="field__label">Max tool calls</span>
          <input
            id="agent-max-tool-calls"
            v-model.number="maxToolCalls"
            class="input"
            type="number"
            min="0"
            max="10"
            step="1"
            required
            :disabled="busy"
          />
        </label>

        <label class="agent-field" for="agent-timeout">
          <span class="field__label">Timeout (ms)</span>
          <input
            id="agent-timeout"
            v-model.number="timeoutMs"
            class="input"
            type="number"
            min="1000"
            max="300000"
            step="1000"
            required
            :disabled="busy"
          />
          <span class="field__hint">{{ seconds(timeoutMs) }}</span>
        </label>

        <label class="agent-field" for="agent-output-tokens">
          <span class="field__label">Max output tokens</span>
          <input
            id="agent-output-tokens"
            v-model.number="maxOutputTokens"
            class="input"
            type="number"
            min="16"
            max="8192"
            step="1"
            required
            :disabled="busy"
          />
        </label>
      </div>

      <div class="agent-form__toggles">
        <label class="agent-toggle">
          <input v-model="isPublic" type="checkbox" :disabled="busy" />
          <span>
            <span class="agent-toggle__name">Public</span>
            <span class="agent-toggle__hint muted">
              Visible in every member's directory. Private agents are hidden until granted.
            </span>
          </span>
        </label>

        <label class="agent-toggle">
          <input v-model="enabled" type="checkbox" :disabled="busy" />
          <span>
            <span class="agent-toggle__name">Enabled</span>
            <span class="agent-toggle__hint muted">
              When off, the agent stays in its conversations but does not answer.
            </span>
          </span>
        </label>
      </div>

      <div class="agent-form__actions">
        <button type="button" class="button button--quiet" :disabled="busy" @click="emit('close')">
          Cancel
        </button>
        <button type="submit" class="button button--primary" :disabled="busy">
          {{ busy ? "Saving…" : mode === "create" ? "Create agent" : "Save changes" }}
        </button>
      </div>
    </form>
  </AdminDialog>
</template>

<style scoped>
.agent-form {
  width: min(680px, calc(100vw - 32px));
  max-height: calc(100vh - 48px);
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 20px;
}

.agent-form__head {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.agent-form__title {
  margin: 0;
  font-size: var(--fs-20);
}

.agent-form__lede {
  margin: 0;
  max-width: 64ch;
  font-size: var(--fs-13);
}

.agent-form__grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.agent-form__grid--four {
  grid-template-columns: repeat(4, minmax(0, 1fr));
}

.agent-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.agent-form__prompt {
  min-height: 92px;
  resize: vertical;
}

.field__hint {
  font-size: var(--fs-11);
  color: var(--text-3);
}

.agent-form__tools {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0;
  padding: 0;
  border: 0;
}

.agent-form__tools legend {
  margin-bottom: 2px;
}

.agent-check {
  display: flex;
  gap: 8px;
  align-items: flex-start;
  padding: 6px 8px;
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  cursor: pointer;
}

.agent-check:has(input:checked) {
  border-color: var(--accent);
  background: var(--accent-soft);
}

.agent-check__text {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}

.agent-check__name {
  font-size: var(--fs-13);
  font-weight: var(--fw-600);
}

.agent-check__description {
  font-size: var(--fs-12);
}

.agent-form__toggles {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.agent-toggle {
  display: flex;
  gap: 8px;
  align-items: flex-start;
  font-size: var(--fs-13);
  cursor: pointer;
}

.agent-toggle input {
  margin-top: 3px;
}

.agent-toggle span {
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.agent-toggle__name {
  font-weight: var(--fw-600);
}

.agent-toggle__hint {
  font-size: var(--fs-12);
}

.agent-form__actions {
  position: sticky;
  bottom: -20px;
  z-index: 1;
  display: flex;
  gap: 8px;
  justify-content: flex-end;
  margin: 0 -20px -20px;
  padding: 12px 20px;
  border-top: 1px solid var(--line);
  background: var(--surface-1);
}

@media (max-width: 640px) {
  .agent-form {
    max-height: calc(100vh - 32px);
  }

  .agent-form__grid,
  .agent-form__grid--four,
  .agent-form__toggles {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
