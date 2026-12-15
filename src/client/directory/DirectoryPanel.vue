<script setup lang="ts">
/**
 * The directory (`FR-7`, `FR-8`): debounced `GET /api/users?q=`, avatar,
 * presence dot, display name. Opening a person shows the profile card; the two
 * actions are events, stubbed by ChatPage until CHAT-UI wires conversations.
 */
import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import { ApiError, isAbortError, request } from "../api";
import { useSession } from "../session";
import AgentBadge from "../ui/AgentBadge.vue";
import Avatar from "../ui/Avatar.vue";
import ProfileCard from "./ProfileCard.vue";
import type { DirectoryUser } from "./types";

const emit = defineEmits<{
  message: [user: DirectoryUser];
  addToGroup: [user: DirectoryUser];
}>();

const { signedIn } = useSession();

const query = ref("");
const results = ref<DirectoryUser[]>([]);
const loading = ref(false);
const error = ref<string | null>(null);
const selected = ref<DirectoryUser | null>(null);

let timer = 0;
let inFlight: AbortController | null = null;

async function search(term: string): Promise<void> {
  if (!signedIn.value) {
    error.value = "Sign in to browse people.";
    return;
  }
  inFlight?.abort();
  const own = new AbortController();
  inFlight = own;
  loading.value = true;
  error.value = null;
  try {
    const payload = await request<{ users: DirectoryUser[] }>(
      `/api/users?q=${encodeURIComponent(term)}`,
      { signal: own.signal },
    );
    results.value = payload.users;
  } catch (cause) {
    if (isAbortError(cause)) return;
    results.value = [];
    error.value =
      cause instanceof ApiError && cause.status === 401
        ? "Sign in to browse people."
        : cause instanceof Error
          ? cause.message
          : "The directory is unavailable.";
  } finally {
    if (!own.signal.aborted) loading.value = false;
  }
}

function onProfileMessage(user: DirectoryUser): void {
  selected.value = null;
  emit("message", user);
}

function onProfileAddToGroup(user: DirectoryUser): void {
  selected.value = null;
  emit("addToGroup", user);
}

function resultSummary(): string {
  const total = results.value.length;
  const agents = results.value.filter((person) => person.kind === "agent").length;
  const people = total - agents;
  const personWord = people === 1 ? "person" : "people";
  const agentWord = agents === 1 ? "agent" : "agents";
  if (agents === 0) return `${people} ${personWord}`;
  if (people === 0) return `${agents} ${agentWord}`;
  return `${people} ${personWord} · ${agents} ${agentWord}`;
}

function scheduleSearch(): void {
  clearTimeout(timer);
  timer = window.setTimeout(() => void search(query.value.trim()), 250);
}

onMounted(() => {
  if (signedIn.value) void search("");
  else error.value = "Sign in to browse people.";
});

// The guard resolves the session before the route renders, but a retry on the
// shell can sign in afterwards; load then.
watch(signedIn, (value) => {
  if (value) void search(query.value.trim());
});

onBeforeUnmount(() => {
  clearTimeout(timer);
  inFlight?.abort();
});
</script>

<template>
  <section class="directory" aria-labelledby="directory-heading">
    <h2 id="directory-heading" class="directory__heading">People</h2>

    <div class="directory__search">
      <label class="visually-hidden" for="directory-search">Search people</label>
      <input
        id="directory-search"
        v-model="query"
        class="input"
        type="search"
        name="directory-search"
        placeholder="Search by name or handle"
        autocomplete="off"
        :disabled="!signedIn"
        :aria-describedby="error ? 'directory-status' : undefined"
        @input="scheduleSearch"
      />
    </div>

    <p id="directory-status" class="directory__status muted" role="status">
      <span v-if="loading">Searching…</span>
      <span v-else-if="error">{{ error }}</span>
      <span v-else-if="results.length === 0">No one matches “{{ query }}”.</span>
      <span v-else>{{ resultSummary() }}</span>
    </p>

    <ul v-if="results.length > 0" class="directory__list">
      <li v-for="person in results" :key="person.id">
        <button type="button" class="directory__person" @click="selected = person">
          <Avatar
            :url="person.avatarUrl"
            :name="person.displayName"
            :presence="person.kind === 'agent' ? null : person.presence"
          />
          <span class="directory__text">
            <span class="directory__line">
              <span class="directory__name">{{ person.displayName }}</span>
              <AgentBadge v-if="person.kind === 'agent'" />
            </span>
            <span class="directory__handle">@{{ person.handle }}</span>
          </span>
        </button>
      </li>
    </ul>

    <ProfileCard
      v-if="selected"
      :user="selected"
      @close="selected = null"
      @message="onProfileMessage"
      @add-to-group="onProfileAddToGroup"
    />
  </section>
</template>

<style scoped>
.directory {
  padding: 16px 12px;
  border-top: 1px solid var(--line);
}

.directory__heading {
  margin-bottom: 8px;
  font-size: var(--fs-13);
  font-weight: var(--fw-600);
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--text-2);
}

.directory__status {
  margin: 8px 0 0;
  font-size: var(--fs-13);
  min-height: 1.45em;
}

.directory__list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 8px 0 0;
  padding: 0;
  list-style: none;
}

.directory__person {
  display: flex;
  gap: 10px;
  align-items: center;
  width: 100%;
  padding: 8px;
  border: 0;
  border-radius: var(--radius-md);
  background: transparent;
  color: var(--text);
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.directory__person:hover {
  background: var(--surface-2);
}

.directory__text {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.directory__line {
  display: flex;
  gap: 6px;
  align-items: center;
  min-width: 0;
}

.directory__name {
  min-width: 0;
  overflow: hidden;
  font-size: var(--fs-14);
  font-weight: var(--fw-500);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.directory__handle {
  font-size: var(--fs-13);
  color: var(--text-2);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
