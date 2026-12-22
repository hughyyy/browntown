<script setup lang="ts">
/**
 * The polls area in a group thread (`FR-53`): a collapsible strip under the
 * header with every poll in the conversation and a create button. Live
 * `poll.updated` frames update the shared cache; opening refreshes once.
 */
import { computed, ref, watch } from "vue";
import Icon from "./Icon.vue";
import PollCard from "./PollCard.vue";
import PollCreateDialog from "./PollCreateDialog.vue";
import {
  POLL_COST,
  ensurePolls,
  pollsByConversation,
  pollsError,
  pollsLoading,
} from "./governance";
import type { ConversationSummary } from "./types";

const props = defineProps<{
  conversationId: number;
  summary: ConversationSummary;
}>();

const open = ref(false);
const creating = ref(false);

const polls = computed(() => pollsByConversation[props.conversationId] ?? []);
const loading = computed(() => pollsLoading[props.conversationId] === true);
const error = computed(() => pollsError[props.conversationId] ?? null);
const openCount = computed(() => polls.value.filter((poll) => poll.closedAt === null).length);
const canCreate = computed(() => props.summary.kind === "group" && !props.summary.isArchived);

watch(
  () => props.conversationId,
  (id) => {
    open.value = false;
    creating.value = false;
    void ensurePolls(id);
  },
  { immediate: true },
);

function toggle(): void {
  open.value = !open.value;
  if (open.value) void ensurePolls(props.conversationId, true);
}

function onCreated(): void {
  creating.value = false;
  open.value = true;
}
</script>

<template>
  <section class="polls" aria-label="Polls">
    <div class="polls__bar">
      <button
        type="button"
        class="polls__toggle"
        :aria-expanded="open"
        aria-controls="polls-body"
        @click="toggle"
      >
        <Icon name="chevron-right" :size="14" class="polls__chevron" :class="{ 'polls__chevron--open': open }" />
        <span>Polls</span>
        <span class="polls__count">{{ polls.length }}</span>
        <span v-if="openCount > 0" class="polls__open">{{ openCount }} open</span>
      </button>

      <button
        v-if="canCreate"
        type="button"
        class="polls__new"
        @click="creating = true"
      >
        <Icon name="plus" :size="14" />
        New poll
        <span class="polls__cost">{{ POLL_COST }} tokens</span>
      </button>
    </div>

    <div v-if="open" id="polls-body" class="polls__body">
      <p v-if="loading && polls.length === 0" class="polls__status muted" role="status">
        Loading polls…
      </p>
      <p v-else-if="error" class="polls__error" role="alert">
        {{ error }}
        <button type="button" class="button button--quiet polls__retry" @click="ensurePolls(conversationId, true)">
          Retry
        </button>
      </p>
      <p v-else-if="polls.length === 0" class="polls__empty muted">
        No polls yet. Start one for {{ POLL_COST }} tokens.
      </p>
      <ul v-else class="polls__list">
        <li v-for="poll in polls" :key="poll.id">
          <PollCard :poll="poll" :summary="summary" />
        </li>
      </ul>
    </div>

    <PollCreateDialog
      v-if="creating"
      :conversation-id="conversationId"
      @close="creating = false"
      @created="onCreated"
    />
  </section>
</template>

<style scoped>
.polls {
  flex: none;
  border-bottom: 1px solid var(--line);
  background: color-mix(in srgb, var(--surface-1) 88%, transparent);
}

.polls__bar {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
  padding: 4px 12px;
}

.polls__toggle {
  display: inline-flex;
  gap: 6px;
  align-items: center;
  min-height: 32px;
  padding: 2px 6px;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text-2);
  font: inherit;
  font-size: var(--fs-13);
  font-weight: var(--fw-600);
  cursor: pointer;
}

.polls__toggle:hover {
  background: var(--surface-2);
  color: var(--text);
}

.polls__chevron {
  transition: transform var(--dur-2) var(--ease-out);
}

.polls__chevron--open {
  transform: rotate(90deg);
}

.polls__count {
  padding: 0 6px;
  border: 1px solid var(--line);
  border-radius: var(--radius-pill);
  background: var(--surface-2);
  font-size: var(--fs-11);
  font-variant-numeric: tabular-nums;
}

.polls__open {
  font-size: var(--fs-11);
  font-weight: var(--fw-400, 400);
}

.polls__new {
  display: inline-flex;
  gap: 4px;
  align-items: center;
  min-height: 32px;
  margin-left: auto;
  padding: 2px 10px;
  border: 1px solid var(--line);
  border-radius: var(--radius-pill);
  background: var(--surface-1);
  color: var(--text);
  font: inherit;
  font-size: var(--fs-12);
  cursor: pointer;
}

.polls__new:hover {
  background: var(--surface-2);
}

.polls__cost {
  color: var(--text-2);
}

.polls__body {
  max-height: 320px;
  padding: 0 12px 10px;
  overflow-y: auto;
  overscroll-behavior: contain;
}

.polls__status,
.polls__empty {
  margin: 4px 0;
  font-size: var(--fs-13);
}

.polls__error {
  display: flex;
  gap: 8px;
  align-items: center;
  margin: 4px 0;
  padding: 6px 8px;
  border: 1px solid var(--err);
  border-radius: var(--radius-sm);
  background: var(--err-soft);
  font-size: var(--fs-12);
}

.polls__retry {
  min-height: 28px;
  padding: 2px 8px;
  font-size: var(--fs-12);
}

.polls__list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
}
</style>
