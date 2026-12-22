<script setup lang="ts">
/**
 * One poll in the polls panel (`FR-53`, `FR-54`): question, options with vote
 * counts, voting that honours single/multiple choice, open-poll option entry,
 * and closing for the creator or an owner/admin.
 */
import { computed, ref, watch } from "vue";
import type { PollOptionView, PollView } from "../../shared/types";
import { useSession } from "../session";
import { absoluteTime, relativeTime } from "../ui/format";
import {
  addPollOption,
  closePoll,
  governanceError,
  votePoll,
} from "./governance";
import type { ConversationSummary } from "./types";
import { useChat } from "./store";

const props = defineProps<{
  poll: PollView;
  summary: ConversationSummary;
}>();

const chat = useChat();
const session = useSession();

const busy = ref(false);
const error = ref<string | null>(null);
const newOption = ref("");

const closed = computed(() => props.poll.closedAt !== null);
const mine = computed(() => new Set(props.poll.myVotes));
const maxVotes = computed(() => Math.max(0, ...props.poll.options.map((option) => option.votes)));

const KIND_LABEL: Record<PollView["kind"], string> = {
  yes_no: "Yes / No",
  fixed: "Fixed options",
  open: "Open answers",
};

const kindLabel = computed(() => KIND_LABEL[props.poll.kind]);
const choiceLabel = computed(() => (props.poll.choice === "single" ? "Single choice" : "Multiple choice"));

const canClose = computed(
  () =>
    !closed.value &&
    (props.poll.createdBy === chat.meId() ||
      props.summary.role === "owner" ||
      session.me.value?.user.isAdmin === true),
);

function scanPeople(): void {
  chat.ensurePerson(props.poll.createdBy);
  for (const option of props.poll.options) {
    if (option.addedBy !== null) chat.ensurePerson(option.addedBy);
    for (const voter of option.voters) chat.ensurePerson(voter);
  }
}

watch(
  () => props.poll,
  () => scanPeople(),
  { immediate: true },
);

function nameOf(userId: number | null): string {
  if (userId === null) return "Someone";
  const person = chat.personOf(userId);
  return person?.displayName ?? `User ${userId}`;
}

function voterTitle(option: PollOptionView): string {
  if (option.votes === 0) return "No votes yet";
  const names = option.voters.map((id) => nameOf(id)).join(", ");
  return `${option.votes} ${option.votes === 1 ? "vote" : "votes"}: ${names}`;
}

function barWidth(option: PollOptionView): string {
  if (maxVotes.value === 0) return "0%";
  return `${Math.round((option.votes / maxVotes.value) * 100)}%`;
}

async function vote(optionId: number): Promise<void> {
  if (busy.value || closed.value) return;
  let ids: number[];
  if (props.poll.choice === "single") {
    if (mine.value.has(optionId)) return;
    ids = [optionId];
  } else {
    const next = new Set(mine.value);
    if (next.has(optionId)) next.delete(optionId);
    else next.add(optionId);
    if (next.size === 0) return;
    ids = [...next];
  }
  busy.value = true;
  error.value = null;
  try {
    await votePoll(props.poll.id, ids);
  } catch (cause) {
    error.value = governanceError(cause, "The vote didn't save.");
  } finally {
    busy.value = false;
  }
}

async function submitOption(): Promise<void> {
  if (busy.value || closed.value || props.poll.kind !== "open") return;
  const label = newOption.value.trim();
  if (label === "" || [...label].length > 80) return;
  busy.value = true;
  error.value = null;
  try {
    await addPollOption(props.poll.id, label);
    newOption.value = "";
  } catch (cause) {
    error.value = governanceError(cause, "The option couldn't be added.");
  } finally {
    busy.value = false;
  }
}

async function close(): Promise<void> {
  if (busy.value || !canClose.value) return;
  busy.value = true;
  error.value = null;
  try {
    await closePoll(props.poll.id);
  } catch (cause) {
    error.value = governanceError(cause, "The poll couldn't be closed.");
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <article class="poll" :class="{ 'poll--closed': closed }" :aria-label="`Poll: ${poll.question}`">
    <header class="poll__head">
      <h4 class="poll__question">{{ poll.question }}</h4>
      <p class="poll__meta">
        <span>{{ kindLabel }}</span>
        <span aria-hidden="true">·</span>
        <span>{{ choiceLabel }}</span>
        <span aria-hidden="true">·</span>
        <span v-if="closed" :title="absoluteTime(poll.closedAt ?? poll.closesAt)">Closed</span>
        <span v-else :title="absoluteTime(poll.closesAt)">Closes {{ relativeTime(poll.closesAt) }}</span>
        <span aria-hidden="true">·</span>
        <span>by {{ nameOf(poll.createdBy) }}</span>
      </p>
    </header>

    <ul class="poll__options">
      <li v-for="option in poll.options" :key="option.id" class="poll__option-row">
        <button
          type="button"
          class="poll__option"
          :class="{ 'poll__option--mine': mine.has(option.id), 'poll__option--closed': closed }"
          :disabled="closed || busy"
          :aria-pressed="mine.has(option.id)"
          :title="voterTitle(option)"
          @click="vote(option.id)"
        >
          <span class="poll__option-bar" :style="{ width: barWidth(option) }" aria-hidden="true"></span>
          <span class="poll__option-label">{{ option.label }}</span>
          <span class="poll__option-votes">{{ option.votes }}</span>
        </button>
        <p v-if="option.addedBy !== null" class="poll__added">Added by {{ nameOf(option.addedBy) }}</p>
      </li>
    </ul>

    <p v-if="error" class="poll__error" role="alert">{{ error }}</p>

    <div class="poll__footer">
      <form
        v-if="poll.kind === 'open' && !closed"
        class="poll__add"
        @submit.prevent="submitOption"
      >
        <label class="visually-hidden" :for="`poll-add-${poll.id}`">Add an option</label>
        <input
          :id="`poll-add-${poll.id}`"
          v-model="newOption"
          class="input poll__add-input"
          type="text"
          maxlength="80"
          placeholder="Add an option…"
          :disabled="busy"
        />
        <button
          type="submit"
          class="button button--quiet"
          :disabled="busy || newOption.trim() === ''"
        >
          Add
        </button>
      </form>

      <button
        v-if="canClose"
        type="button"
        class="button button--quiet poll__close"
        :disabled="busy"
        @click="close"
      >
        {{ busy ? "Working…" : "Close poll" }}
      </button>
    </div>
  </article>
</template>

<style scoped>
.poll {
  padding: 10px 12px;
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--surface-1);
}

.poll--closed {
  background: var(--surface-2);
}

.poll__head {
  margin-bottom: 8px;
}

.poll__question {
  margin: 0 0 2px;
  font-size: var(--fs-15);
  font-weight: var(--fw-600);
  overflow-wrap: anywhere;
}

.poll__meta {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin: 0;
  font-size: var(--fs-12);
  color: var(--text-2);
}

.poll__options {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.poll__option-row {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.poll__option {
  position: relative;
  display: flex;
  gap: 8px;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  min-height: 36px;
  padding: 6px 10px;
  overflow: hidden;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-md);
  background: var(--surface-2);
  color: var(--text);
  font: inherit;
  font-size: var(--fs-14);
  text-align: left;
  cursor: pointer;
}

.poll__option:hover:not(:disabled) {
  border-color: var(--accent);
}

.poll__option:disabled {
  cursor: default;
}

.poll__option--mine {
  border-color: var(--accent-strong);
  font-weight: var(--fw-600);
}

.poll__option-bar {
  position: absolute;
  top: 0;
  bottom: 0;
  left: 0;
  background: var(--accent-soft);
  pointer-events: none;
}

.poll__option-label,
.poll__option-votes {
  position: relative;
  z-index: 1;
}

.poll__option-label {
  min-width: 0;
  overflow-wrap: anywhere;
}

.poll__option-votes {
  flex: none;
  color: var(--text-2);
  font-variant-numeric: tabular-nums;
}

.poll__added {
  margin: 0 0 0 4px;
  font-size: var(--fs-11);
  color: var(--text-2);
}

.poll__error {
  margin: 8px 0 0;
  padding: 6px 8px;
  border: 1px solid var(--err);
  border-radius: var(--radius-sm);
  background: var(--err-soft);
  font-size: var(--fs-12);
}

.poll__footer {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
  margin-top: 8px;
}

.poll__add {
  display: flex;
  flex: 1 1 200px;
  gap: 6px;
  align-items: center;
}

.poll__add-input {
  min-width: 0;
  padding: 6px 10px;
  font-size: var(--fs-13);
}

.poll__add .button,
.poll__close {
  min-height: 32px;
  padding: 4px 10px;
  font-size: var(--fs-12);
}

.poll__close {
  margin-left: auto;
}
</style>
