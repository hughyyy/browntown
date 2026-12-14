<script setup lang="ts">
/**
 * Adding people to an existing group (`FR-12`, `D-53`). Any member may add;
 * the dialog only offers registered people who are not already in the group.
 * The server answers with the updated summary, which the store merges at once.
 */
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import type { PublicUser } from "../../shared/types";
import { ApiError, isAbortError, request } from "../api";
import Avatar from "../ui/Avatar.vue";
import { announce } from "../ui/status";
import DialogShell from "./DialogShell.vue";
import { useChat } from "./store";

const props = defineProps<{ conversationId: number; existingMemberIds: number[] }>();
const emit = defineEmits<{ close: []; added: [] }>();

const chat = useChat();
const query = ref("");
const results = ref<PublicUser[]>([]);
const selected = ref<number[]>([]);
const selectedPeople = ref<PublicUser[]>([]);
const loading = ref(false);
const adding = ref(false);
const error = ref<string | null>(null);

let debounce = 0;
let inFlight: AbortController | null = null;

const existing = computed(() => new Set(props.existingMemberIds));
const candidates = computed(() =>
  results.value.filter((person) => person.id !== chat.meId() && !existing.value.has(person.id)),
);
const canAdd = computed(() => selected.value.length > 0 && !adding.value);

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
    results.value = answer.users;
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

function isSelected(person: PublicUser): boolean {
  return selected.value.includes(person.id);
}

function toggle(person: PublicUser): void {
  if (isSelected(person)) {
    selected.value = selected.value.filter((id) => id !== person.id);
    selectedPeople.value = selectedPeople.value.filter((entry) => entry.id !== person.id);
    return;
  }
  selected.value = [...selected.value, person.id];
  selectedPeople.value = [...selectedPeople.value, person];
}

async function submit(): Promise<void> {
  if (!canAdd.value) return;
  adding.value = true;
  error.value = null;
  try {
    const count = selected.value.length;
    await chat.addMembers(props.conversationId, selected.value);
    announce(`${count} ${count === 1 ? "member" : "members"} added.`);
    emit("added");
    emit("close");
  } catch (cause) {
    error.value =
      cause instanceof ApiError
        ? cause.message
        : cause instanceof Error
          ? cause.message
          : "Those people couldn't be added.";
  } finally {
    adding.value = false;
  }
}

onMounted(() => {
  void search("");
});

onBeforeUnmount(() => {
  clearTimeout(debounce);
  inFlight?.abort();
});
</script>

<template>
  <DialogShell labelledby="add-members-heading" @close="emit('close')">
    <form class="add-members" @submit.prevent="submit">
      <h2 id="add-members-heading" class="add-members__title">Add members</h2>
      <p class="add-members__hint muted">Any member can add people to this group.</p>

      <p v-if="error" class="form__error" role="alert">{{ error }}</p>

      <div v-if="selectedPeople.length > 0" class="add-members__chips">
        <span v-for="person in selectedPeople" :key="person.id" class="add-members__chip">
          {{ person.displayName }}
          <button
            type="button"
            class="add-members__chip-remove"
            :aria-label="`Remove ${person.displayName} from the selection`"
            @click="toggle(person)"
          >
            ×
          </button>
        </span>
      </div>

      <label class="field">
        <span class="field__label">People</span>
        <input
          v-model="query"
          class="input"
          type="search"
          placeholder="Search by name or handle"
          aria-label="Search people to add"
          autocomplete="off"
          data-autofocus
          @input="scheduleSearch"
        />
      </label>

      <p class="add-members__status muted" role="status">
        <span v-if="loading">Searching…</span>
        <span v-else-if="candidates.length === 0">
          {{ query.trim() === "" ? "Everyone is already in this group." : "No one matches that search." }}
        </span>
        <span v-else>Choose one or more people.</span>
      </p>

      <ul class="add-members__people">
        <li v-for="person in candidates" :key="person.id">
          <label class="add-members__person" :class="{ 'add-members__person--on': isSelected(person) }">
            <input type="checkbox" :checked="isSelected(person)" @change="toggle(person)" />
            <Avatar :url="person.avatarUrl" :name="person.displayName" :size="28" />
            <span class="add-members__person-text">
              <span class="add-members__person-name">{{ person.displayName }}</span>
              <span class="add-members__person-handle">@{{ person.handle }}</span>
            </span>
          </label>
        </li>
      </ul>

      <div class="add-members__actions">
        <button type="button" class="button button--quiet" @click="emit('close')">Cancel</button>
        <button type="submit" class="button button--primary" :disabled="!canAdd">
          {{ adding ? "Adding…" : selected.length > 0 ? `Add ${selected.length}` : "Add members" }}
        </button>
      </div>
    </form>
  </DialogShell>
</template>

<style scoped>
.add-members {
  display: flex;
  flex-direction: column;
  width: min(440px, calc(100vw - 40px));
  max-height: min(640px, calc(100vh - 48px));
  padding: 20px;
  overflow-y: auto;
}

.add-members__title {
  margin-bottom: 4px;
  font-size: var(--fs-20);
}

.add-members__hint {
  margin: 0 0 16px;
  font-size: var(--fs-13);
}

.add-members__chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 8px;
}

.add-members__chip {
  display: inline-flex;
  gap: 6px;
  align-items: center;
  padding: 3px 8px 3px 10px;
  border: 1px solid var(--line);
  border-radius: var(--radius-pill);
  background: var(--surface-2);
  font-size: var(--fs-13);
}

.add-members__chip-remove {
  border: 0;
  background: transparent;
  color: var(--text-2);
  font: inherit;
  line-height: 1;
  cursor: pointer;
}

.add-members__chip-remove:hover {
  color: var(--err);
}

.add-members__status {
  margin: 4px 0 6px;
  font-size: var(--fs-13);
}

.add-members__people {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.add-members__person {
  display: flex;
  gap: 10px;
  align-items: center;
  padding: 6px 8px;
  border-radius: var(--radius-md);
  cursor: pointer;
}

.add-members__person:hover {
  background: var(--surface-2);
}

.add-members__person--on {
  background: var(--surface-2);
  box-shadow: inset 3px 0 0 var(--accent);
}

.add-members__person-text {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.add-members__person-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--fs-14);
}

.add-members__person-handle {
  font-size: var(--fs-12);
  color: var(--text-2);
}

.add-members__actions {
  display: flex;
  gap: 8px;
  justify-content: flex-end;
  margin-top: 16px;
}
</style>
