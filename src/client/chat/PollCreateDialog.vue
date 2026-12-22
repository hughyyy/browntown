<script setup lang="ts">
/**
 * Poll creation dialog (`FR-53`): question, kind, single/multiple choice,
 * fixed options and duration, with the token cost shown and insufficient-token
 * refusals spelled out.
 */
import { computed, ref } from "vue";
import type { PollChoice, PollKind, PollView } from "../../shared/types";
import DialogShell from "./DialogShell.vue";
import {
  POLL_COST,
  createPoll,
  governanceError,
  isInsufficientTokens,
} from "./governance";

const props = defineProps<{ conversationId: number }>();

const emit = defineEmits<{
  close: [];
  created: [poll: PollView];
}>();

const question = ref("");
const kind = ref<PollKind>("yes_no");
const choice = ref<PollChoice>("single");
const options = ref<string[]>(["", ""]);
const duration = ref("24");
const busy = ref(false);
const error = ref<string | null>(null);

const questionLength = computed(() => [...question.value.trim()].length);
const trimmedOptions = computed(() => options.value.map((option) => option.trim()));

const optionsValid = computed(() => {
  if (kind.value !== "fixed") return true;
  const values = trimmedOptions.value;
  return (
    values.length >= 2 &&
    values.length <= 10 &&
    values.every((value) => value !== "" && [...value].length <= 80)
  );
});

const durationRaw = computed(() => String(duration.value ?? "").trim());

const durationNumber = computed(() => {
  const parsed = Number(durationRaw.value);
  return Number.isFinite(parsed) && parsed > 0 && parsed <= 168 ? parsed : null;
});

const durationValid = computed(() => durationRaw.value === "" || durationNumber.value !== null);

const canSubmit = computed(
  () =>
    questionLength.value >= 1 &&
    questionLength.value <= 200 &&
    optionsValid.value &&
    durationValid.value,
);

function addOption(): void {
  if (options.value.length < 10) options.value = [...options.value, ""];
}

function removeOption(index: number): void {
  if (options.value.length > 2) {
    options.value = options.value.filter((_, position) => position !== index);
  }
}

async function submit(): Promise<void> {
  if (!canSubmit.value || busy.value) return;
  busy.value = true;
  error.value = null;
  try {
    const input = {
      kind: kind.value,
      choice: choice.value,
      question: question.value.trim(),
      ...(kind.value === "fixed" ? { options: trimmedOptions.value } : {}),
      ...(durationRaw.value !== "" && durationNumber.value !== null
        ? { durationHours: durationNumber.value }
        : {}),
    };
    const poll = await createPoll(props.conversationId, input);
    emit("created", poll);
  } catch (cause) {
    error.value = isInsufficientTokens(cause)
      ? `Not enough tokens. Creating a poll costs ${POLL_COST} tokens.`
      : governanceError(cause, "The poll couldn't be created.");
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <DialogShell labelledby="poll-create-heading" @close="emit('close')">
    <div class="poll-dialog">
      <h2 id="poll-create-heading" class="poll-dialog__title">New poll</h2>

      <form @submit.prevent="submit">
        <p v-if="error" class="form__error" role="alert">{{ error }}</p>

        <div class="field">
          <label class="field__label" for="poll-question">Question</label>
          <input
            id="poll-question"
            v-model="question"
            class="input"
            type="text"
            maxlength="200"
            required
            data-autofocus
            :disabled="busy"
          />
          <span class="counter">{{ questionLength }}/200</span>
        </div>

        <div class="field">
          <label class="field__label" for="poll-kind">Kind</label>
          <select id="poll-kind" v-model="kind" class="select" :disabled="busy">
            <option value="yes_no">Yes / No</option>
            <option value="fixed">Fixed options</option>
            <option value="open">Open answers (members can add options)</option>
          </select>
        </div>

        <fieldset class="poll-dialog__choice">
          <legend class="field__label">Choice</legend>
          <label class="poll-dialog__radio">
            <input v-model="choice" type="radio" name="poll-choice" value="single" :disabled="busy" />
            Single choice
          </label>
          <label class="poll-dialog__radio">
            <input v-model="choice" type="radio" name="poll-choice" value="multiple" :disabled="busy" />
            Multiple choice
          </label>
        </fieldset>

        <fieldset v-if="kind === 'fixed'" class="poll-dialog__options">
          <legend class="field__label">Options (2–10, each up to 80 characters)</legend>
          <div v-for="(_option, index) in options" :key="index" class="poll-dialog__option-row">
            <label class="visually-hidden" :for="`poll-option-${index}`">Option {{ index + 1 }}</label>
            <input
              :id="`poll-option-${index}`"
              v-model="options[index]"
              class="input"
              type="text"
              maxlength="80"
              :disabled="busy"
            />
            <button
              v-if="options.length > 2"
              type="button"
              class="button button--quiet poll-dialog__remove"
              :aria-label="`Remove option ${index + 1}`"
              :disabled="busy"
              @click="removeOption(index)"
            >
              Remove
            </button>
          </div>
          <button
            v-if="options.length < 10"
            type="button"
            class="button button--quiet poll-dialog__add-option"
            :disabled="busy"
            @click="addOption"
          >
            Add option
          </button>
        </fieldset>

        <div class="field">
          <label class="field__label" for="poll-duration">Duration (hours)</label>
          <input
            id="poll-duration"
            v-model="duration"
            class="input"
            type="number"
            min="1"
            max="168"
            step="1"
            inputmode="numeric"
            :disabled="busy"
          />
          <p class="field__hint">Default 24 hours, maximum 7 days (168 hours).</p>
        </div>

        <p class="poll-dialog__cost">
          Creating a poll costs <strong>{{ POLL_COST }} tokens</strong>.
        </p>

        <div class="poll-dialog__actions">
          <button type="button" class="button button--quiet" :disabled="busy" @click="emit('close')">
            Cancel
          </button>
          <button type="submit" class="button button--primary" :disabled="!canSubmit || busy">
            {{ busy ? "Creating…" : `Create poll (${POLL_COST} tokens)` }}
          </button>
        </div>
      </form>
    </div>
  </DialogShell>
</template>

<style scoped>
.poll-dialog {
  width: min(460px, calc(100vw - 32px));
  padding: 20px;
}

.poll-dialog__title {
  margin-bottom: 14px;
  font-size: var(--fs-16);
}

.poll-dialog__choice,
.poll-dialog__options {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0 0 16px;
  padding: 0;
  border: 0;
}

.poll-dialog__radio {
  display: flex;
  gap: 8px;
  align-items: center;
  font-size: var(--fs-14);
}

.poll-dialog__option-row {
  display: flex;
  gap: 6px;
  align-items: center;
}

.poll-dialog__remove,
.poll-dialog__add-option {
  flex: none;
  min-height: 34px;
  padding: 4px 10px;
  font-size: var(--fs-12);
}

.poll-dialog__add-option {
  align-self: flex-start;
}

.poll-dialog__cost {
  margin: 0 0 16px;
  font-size: var(--fs-13);
  color: var(--text-2);
}

.poll-dialog__actions {
  display: flex;
  gap: 8px;
  justify-content: flex-end;
}
</style>
