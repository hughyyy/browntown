<script setup lang="ts">
/**
 * Create a group (`FR-11`): a name and initial members from the directory. The
 * creator becomes owner (the server decides); the dialog is also how the
 * directory's "Add to group" action lands.
 */
import { computed, onMounted, ref } from "vue";
import type { PublicUser } from "../../shared/types";
import { ApiError, isAbortError, request } from "../api";
import Avatar from "../ui/Avatar.vue";
import { announce } from "../ui/status";
import DialogShell from "./DialogShell.vue";
import { useChat } from "./store";
import type { ConversationSummary } from "./types";

const props = withDefaults(defineProps<{ initialMemberIds?: number[] }>(), {
  initialMemberIds: () => [],
});
const emit = defineEmits<{ close: []; created: [summary: ConversationSummary] }>();

const chat = useChat();
const name = ref("");
const query = ref("");
const results = ref<PublicUser[]>([]);
const selected = ref<number[]>([...props.initialMemberIds]);
const loading = ref(false);
const creating = ref(false);
const error = ref<string | null>(null);
const selectedPeople = ref<PublicUser[]>([]);

let debounce = 0;
let inFlight: AbortController | null = null;

// Members are optional (`FR-12`, `D-53`): a solo group is a valid start.
const canSubmit = computed(() => name.value.trim().length > 0 && !creating.value);

async function search(term: string): Promise<void> {
  inFlight?.abort();
  const own = new AbortController();
  inFlight = own;
  loading.value = true;
  try {
    const answer = await request<{ users: PublicUser[] }>(
      `/api/users?q=${encodeURIComponent(term)}`,
      { signal: own.signal },
    );
    results.value = answer.users.filter((user) => user.id !== chat.meId());
  } catch (cause) {
    if (isAbortError(cause)) return;
    results.value = [];
  } finally {
    if (!own.signal.aborted) loading.value = false;
  }
}

function scheduleSearch(): void {
  clearTimeout(debounce);
  debounce = window.setTimeout(() => void search(query.value.trim()), 250);
}

function toggle(person: PublicUser): void {
  const index = selected.value.indexOf(person.id);
  if (index === -1) {
    selected.value = [...selected.value, person.id];
    selectedPeople.value = [...selectedPeople.value, person];
  } else {
    selected.value = selected.value.filter((id) => id !== person.id);
    selectedPeople.value = selectedPeople.value.filter((entry) => entry.id !== person.id);
  }
}

function isSelected(person: PublicUser): boolean {
  return selected.value.includes(person.id);
}

async function submit(): Promise<void> {
  if (!canSubmit.value) return;
  creating.value = true;
  error.value = null;
  try {
    const summary = await chat.createGroup(name.value.trim(), selected.value);
    announce(`${summary.name ?? "Group"} created.`);
    emit("created", summary);
  } catch (cause) {
    error.value =
      cause instanceof ApiError
        ? cause.message
        : cause instanceof Error
          ? cause.message
          : "The group couldn't be created.";
  } finally {
    creating.value = false;
  }
}

onMounted(() => {
  void search("");
  // The prefilled people came from a profile card; fetch them so the chips
  // above the search show a name instead of an id.
  for (const id of props.initialMemberIds) {
    void request<{ user: PublicUser }>(`/api/users/${id}`).then(
      ({ user }) => {
        if (!selectedPeople.value.some((person) => person.id === user.id)) {
          selectedPeople.value = [...selectedPeople.value, user];
        }
      },
      () => undefined,
    );
  }
});
</script>

<template>
  <DialogShell labelledby="new-group-heading" @close="emit('close')">
    <form class="new-group" @submit.prevent="submit">
      <h2 id="new-group-heading" class="new-group__title">New group</h2>

      <label class="field">
        <span class="field__label">Group name</span>
        <input
          v-model="name"
          class="input"
          type="text"
          name="group-name"
          maxlength="64"
          autocomplete="off"
          data-autofocus
          required
        />
      </label>

      <p v-if="error" class="form__error" role="alert">{{ error }}</p>

      <div class="field">
        <span class="field__label">Members</span>
        <div v-if="selectedPeople.length > 0" class="new-group__chips">
          <span v-for="person in selectedPeople" :key="person.id" class="new-group__chip">
            {{ person.displayName }}
            <button
              type="button"
              class="new-group__chip-remove"
              :aria-label="`Remove ${person.displayName}`"
              @click="toggle(person)"
            >
              ×
            </button>
          </span>
        </div>
        <input
          v-model="query"
          class="input new-group__search"
          type="search"
          placeholder="Search people by name or handle"
          aria-label="Search people"
          autocomplete="off"
          @input="scheduleSearch"
        />
      </div>

      <p class="new-group__status muted" role="status">
        <span v-if="loading">Searching…</span>
        <span v-else-if="results.length === 0">No one matches “{{ query }}”.</span>
        <span v-else>Choose people now, or add them later.</span>
      </p>
      <p class="new-group__hint muted">
        You can create the group with no one else and add members from its details later.
      </p>

      <ul class="new-group__people">
        <li v-for="person in results" :key="person.id">
          <label class="new-group__person" :class="{ 'new-group__person--on': isSelected(person) }">
            <input
              type="checkbox"
              :checked="isSelected(person)"
              @change="toggle(person)"
            />
            <Avatar :url="person.avatarUrl" :name="person.displayName" :size="28" />
            <span class="new-group__person-text">
              <span class="new-group__person-name">{{ person.displayName }}</span>
              <span class="new-group__person-handle">@{{ person.handle }}</span>
            </span>
          </label>
        </li>
      </ul>

      <div class="new-group__actions">
        <button type="button" class="button button--quiet" @click="emit('close')">Cancel</button>
        <button type="submit" class="button button--primary" :disabled="!canSubmit">
          {{ creating ? "Creating…" : "Create group" }}
        </button>
      </div>
    </form>
  </DialogShell>
</template>

<style scoped>
.new-group {
  display: flex;
  flex-direction: column;
  width: min(440px, calc(100vw - 40px));
  max-height: min(640px, calc(100vh - 48px));
  padding: 20px;
  overflow-y: auto;
}

.new-group__title {
  margin-bottom: 16px;
  font-size: var(--fs-20);
}

.new-group__chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 8px;
}

.new-group__chip {
  display: inline-flex;
  gap: 6px;
  align-items: center;
  padding: 3px 8px 3px 10px;
  border: 1px solid var(--line);
  border-radius: var(--radius-pill);
  background: var(--surface-2);
  font-size: var(--fs-13);
}

.new-group__chip-remove {
  border: 0;
  background: transparent;
  color: var(--text-2);
  font: inherit;
  line-height: 1;
  cursor: pointer;
}

.new-group__chip-remove:hover {
  color: var(--err);
}

.new-group__status {
  margin: 4px 0 6px;
  font-size: var(--fs-13);
}

.new-group__hint {
  margin: 0 0 6px;
  font-size: var(--fs-12);
}

.new-group__people {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.new-group__person {
  display: flex;
  gap: 10px;
  align-items: center;
  padding: 6px 8px;
  border-radius: var(--radius-md);
  cursor: pointer;
}

.new-group__person:hover {
  background: var(--surface-2);
}

.new-group__person--on {
  background: var(--surface-2);
  box-shadow: inset 3px 0 0 var(--accent);
}

.new-group__person-text {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.new-group__person-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--fs-14);
}

.new-group__person-handle {
  font-size: var(--fs-12);
  color: var(--text-2);
}

.new-group__actions {
  display: flex;
  gap: 8px;
  justify-content: flex-end;
  margin-top: 16px;
}
</style>
