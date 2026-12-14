<script setup lang="ts">
/**
 * Full-text search (`FR-27`): ⌘K / Ctrl-K, debounced `GET /api/search`, grouped
 * by conversation, with the server's `<mark>` segments rendered as real text
 * nodes (never raw HTML). Results filter by conversation and author, navigate by
 * arrow keys, and open the message with a jump.
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { ApiError, isAbortError, request } from "../api";
import { relativeTime } from "../ui/format";
import Avatar from "../ui/Avatar.vue";
import DialogShell from "./DialogShell.vue";
import { conversationTitle } from "./present";
import { useChat } from "./store";
import type { KnownPerson, SearchHit } from "./types";

const emit = defineEmits<{
  close: [];
  jump: [conversationId: number, messageId: number];
}>();

interface SnippetPart {
  text: string;
  mark: boolean;
}
interface GroupedHit {
  hit: SearchHit;
  index: number;
}
interface ResultGroup {
  conversationId: number;
  title: string;
  hits: GroupedHit[];
}

const chat = useChat();

const query = ref("");
const conversationFilter = ref<number | null>(null);
const authorFilter = ref<number | null>(null);
const results = ref<SearchHit[]>([]);
const loading = ref(false);
const error = ref<string | null>(null);
const searched = ref(false);
const activeIndex = ref(0);
const input = ref<HTMLInputElement | null>(null);

let debounce = 0;
let inFlight: AbortController | null = null;

const conversationOptions = computed(() =>
  [...chat.conversations.value, ...chat.channels.value]
    .filter((entry, index, all) => all.findIndex((other) => other.id === entry.id) === index)
    .map((entry) => ({ id: entry.id, label: conversationTitle(entry, chat.meId()) })),
);

const authorOptions = computed<KnownPerson[]>(() => {
  const source =
    conversationFilter.value === null
      ? Object.values(chat.people)
      : (chat.conversationOf(conversationFilter.value)?.members ?? []);
  const unique = new Map<number, KnownPerson>();
  for (const person of source) unique.set(person.id, person);
  return [...unique.values()].sort((a, b) => a.displayName.localeCompare(b.displayName));
});

const groups = computed<ResultGroup[]>(() => {
  const byConversation = new Map<number, ResultGroup>();
  let index = 0;
  for (const hit of results.value) {
    let group = byConversation.get(hit.conversationId);
    if (group === undefined) {
      const summary = chat.conversationOf(hit.conversationId);
      group = {
        conversationId: hit.conversationId,
        title: summary === undefined ? `Conversation ${hit.conversationId}` : conversationTitle(summary, chat.meId()),
        hits: [],
      };
      byConversation.set(hit.conversationId, group);
    }
    group.hits.push({ hit, index });
    index += 1;
  }
  return [...byConversation.values()];
});

const flatHits = computed<SearchHit[]>(() => groups.value.flatMap((group) => group.hits.map((entry) => entry.hit)));

function schedule(): void {
  clearTimeout(debounce);
  const term = query.value.trim();
  if (term === "") {
    results.value = [];
    searched.value = false;
    loading.value = false;
    return;
  }
  debounce = window.setTimeout(() => void search(term), 280);
}

async function search(term: string): Promise<void> {
  inFlight?.abort();
  const own = new AbortController();
  inFlight = own;
  loading.value = true;
  error.value = null;
  try {
    const params = new URLSearchParams({ q: term });
    if (conversationFilter.value !== null) params.set("conversationId", String(conversationFilter.value));
    if (authorFilter.value !== null) params.set("authorId", String(authorFilter.value));
    const answer = await request<{ results: SearchHit[] }>(`/api/search?${params.toString()}`, {
      signal: own.signal,
    });
    results.value = answer.results;
    searched.value = true;
    activeIndex.value = 0;
    for (const hit of answer.results.slice(0, 20)) chat.ensurePerson(hit.authorId);
  } catch (cause) {
    if (isAbortError(cause)) return;
    results.value = [];
    searched.value = true;
    if (cause instanceof ApiError && cause.code === "rate_limited") {
      error.value = "Too many searches; wait a moment and try again.";
    } else {
      error.value = cause instanceof Error ? cause.message : "Search is unavailable.";
    }
  } finally {
    loading.value = false;
  }
}

watch(query, schedule);
watch([conversationFilter, authorFilter], () => {
  if (authorFilter.value !== null) {
    const allowed = conversationFilter.value === null || (chat.conversationOf(conversationFilter.value)?.members ?? []).some(
      (member) => member.id === authorFilter.value,
    );
    if (!allowed) authorFilter.value = null;
  }
  schedule();
});

function snippetParts(snippet: string): SnippetPart[] {
  const parts: SnippetPart[] = [];
  const pattern = /<mark>(.*?)<\/mark>/g;
  let last = 0;
  let match = pattern.exec(snippet);
  while (match !== null) {
    if ((match.index ?? 0) > last) parts.push({ text: snippet.slice(last, match.index), mark: false });
    parts.push({ text: match[1] ?? "", mark: true });
    last = pattern.lastIndex;
    match = pattern.exec(snippet);
  }
  if (last < snippet.length) parts.push({ text: snippet.slice(last), mark: false });
  return parts;
}

function authorOf(hit: SearchHit): KnownPerson | undefined {
  return chat.personOf(hit.authorId);
}

function move(delta: number): void {
  const total = flatHits.value.length;
  if (total === 0) return;
  activeIndex.value = (activeIndex.value + delta + total) % total;
  void nextTick(() => {
    document.getElementById(`search-hit-${activeIndex.value}`)?.scrollIntoView({ block: "nearest" });
  });
}

function openActive(): void {
  const hit = flatHits.value[activeIndex.value];
  if (hit !== undefined) open(hit);
}

function open(hit: SearchHit): void {
  emit("jump", hit.conversationId, hit.messageId);
}

function clearSearch(): void {
  query.value = "";
  results.value = [];
  searched.value = false;
  input.value?.focus();
}

function onConversationChange(event: Event): void {
  const target = event.target;
  if (!(target instanceof HTMLSelectElement)) return;
  conversationFilter.value = target.value === "" ? null : Number(target.value);
}

function onAuthorChange(event: Event): void {
  const target = event.target;
  if (!(target instanceof HTMLSelectElement)) return;
  authorFilter.value = target.value === "" ? null : Number(target.value);
}

function onInputKeydown(event: KeyboardEvent): void {
  if (event.key === "ArrowDown") {
    event.preventDefault();
    move(1);
  } else if (event.key === "ArrowUp") {
    event.preventDefault();
    move(-1);
  } else if (event.key === "Home") {
    event.preventDefault();
    activeIndex.value = 0;
  } else if (event.key === "End") {
    event.preventDefault();
    activeIndex.value = Math.max(0, flatHits.value.length - 1);
  } else if (event.key === "Enter") {
    event.preventDefault();
    openActive();
  }
}

onMounted(() => {
  input.value?.focus();
  window.addEventListener("keydown", onGlobalKeydown);
});

onBeforeUnmount(() => {
  clearTimeout(debounce);
  inFlight?.abort();
  window.removeEventListener("keydown", onGlobalKeydown);
});

function onGlobalKeydown(event: KeyboardEvent): void {
  if (event.key === "k" && (event.metaKey || event.ctrlKey)) {
    event.preventDefault();
    input.value?.focus();
    input.value?.select();
  }
}
</script>

<template>
  <DialogShell labelledby="search-heading" @close="emit('close')">
    <div class="search">
      <h2 id="search-heading" class="visually-hidden">Search messages</h2>

      <div class="search__head">
        <input
          ref="input"
          v-model="query"
          class="input search__input"
          type="search"
          placeholder="Search messages and transcripts"
          aria-label="Search messages and transcripts"
          autocomplete="off"
          data-autofocus
          role="combobox"
          :aria-expanded="flatHits.length > 0"
          aria-controls="search-results"
          :aria-activedescendant="
            flatHits.length > 0 ? `search-hit-${activeIndex}` : undefined
          "
          @keydown="onInputKeydown"
        />
        <button type="button" class="search__clear" aria-label="Clear search" @click="clearSearch">×</button>
      </div>

      <div class="search__filters">
        <label class="search__filter">
          <span>Conversation</span>
          <select
            class="select"
            :value="conversationFilter === null ? '' : String(conversationFilter)"
            @change="onConversationChange"
          >
            <option value="">All conversations</option>
            <option v-for="option in conversationOptions" :key="option.id" :value="String(option.id)">
              {{ option.label }}
            </option>
          </select>
        </label>
        <label class="search__filter">
          <span>Author</span>
          <select
            class="select"
            :value="authorFilter === null ? '' : String(authorFilter)"
            @change="onAuthorChange"
          >
            <option value="">Anyone</option>
            <option v-for="person in authorOptions" :key="person.id" :value="String(person.id)">
              {{ person.displayName }}
            </option>
          </select>
        </label>
      </div>

      <p v-if="error" class="search__error" role="alert">{{ error }}</p>
      <p v-else-if="loading" class="search__status muted" role="status">Searching…</p>
      <p v-else-if="searched && flatHits.length === 0" class="search__status muted">
        No messages match “{{ query }}”.
      </p>
      <p v-else-if="!searched" class="search__status muted">
        Type a word to search message text and voice-note transcripts.
      </p>

      <ul
        v-if="flatHits.length > 0"
        id="search-results"
        class="search__results"
        role="listbox"
        aria-label="Search results"
      >
        <template v-for="group in groups" :key="group.conversationId">
          <li role="presentation" class="search__group">{{ group.title }}</li>
          <li
            v-for="entry in group.hits"
            :id="`search-hit-${entry.index}`"
            :key="entry.hit.messageId"
            role="option"
            :aria-selected="entry.index === activeIndex"
            class="search__hit"
            @mousedown.prevent
            @click="open(entry.hit)"
          >
            <Avatar
              :url="authorOf(entry.hit)?.avatarUrl ?? null"
              :name="authorOf(entry.hit)?.displayName ?? 'Someone'"
              :size="24"
            />
            <span class="search__hit-text">
              <span class="search__hit-meta">
                <span class="search__hit-author">{{ authorOf(entry.hit)?.displayName ?? "Someone" }}</span>
                <span v-if="entry.hit.source === 'transcript'" class="search__source">Transcript</span>
                <span class="search__hit-time" :title="new Date(entry.hit.createdAt).toLocaleString()">
                  {{ relativeTime(entry.hit.createdAt) }}
                </span>
              </span>
              <span class="search__snippet">
                <template v-for="(part, partIndex) in snippetParts(entry.hit.snippet)" :key="partIndex">
                  <mark v-if="part.mark">{{ part.text }}</mark>
                  <template v-else>{{ part.text }}</template>
                </template>
              </span>
            </span>
          </li>
        </template>
      </ul>

      <p class="search__foot muted">
        <span v-if="flatHits.length > 0">{{ flatHits.length }} results.</span>
        <span>↑↓ to move, Enter to open, Esc to close.</span>
      </p>
    </div>
  </DialogShell>
</template>

<style scoped>
.search {
  display: flex;
  flex-direction: column;
  width: min(620px, calc(100vw - 40px));
  max-height: min(620px, calc(100vh - 48px));
  padding: 16px;
  overflow-y: auto;
}

.search__head {
  display: flex;
  gap: 6px;
  align-items: center;
}

.search__input {
  flex: 1;
}

.search__clear {
  flex: none;
  width: 32px;
  height: 32px;
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: transparent;
  color: var(--text-2);
  font: inherit;
  font-size: 18px;
  line-height: 1;
  cursor: pointer;
}

.search__filters {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 8px;
}

.search__filter {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 4px;
  min-width: 180px;
  font-size: var(--fs-12);
  color: var(--text-2);
}

.search__status,
.search__error {
  margin: 12px 2px;
  font-size: var(--fs-13);
}

.search__error {
  padding: 8px 10px;
  border: 1px solid var(--err);
  border-radius: var(--radius-md);
  background: var(--err-soft);
}

.search__results {
  display: flex;
  flex-direction: column;
  gap: 1px;
  margin: 8px 0 0;
  padding: 0;
  list-style: none;
}

.search__group {
  margin: 8px 0 4px;
  padding: 0 4px;
  font-size: var(--fs-12);
  font-weight: var(--fw-600);
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--text-2);
}

.search__hit {
  display: flex;
  gap: 8px;
  align-items: flex-start;
  padding: 8px;
  border-radius: var(--radius-md);
  cursor: pointer;
}

.search__hit:hover {
  background: var(--surface-2);
}

.search__hit[aria-selected="true"] {
  background: var(--surface-2);
  box-shadow: inset 3px 0 0 var(--accent);
}

.search__hit-text {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.search__hit-meta {
  display: flex;
  gap: 8px;
  align-items: baseline;
  font-size: var(--fs-12);
  color: var(--text-2);
}

.search__hit-author {
  font-weight: var(--fw-600);
  color: var(--text);
}

.search__source {
  padding: 0 6px;
  border: 1px solid var(--line);
  border-radius: var(--radius-pill);
  font-size: var(--fs-11);
}

.search__hit-time {
  margin-left: auto;
}

.search__snippet {
  overflow-wrap: anywhere;
  font-size: var(--fs-13);
  line-height: 1.4;
  color: var(--text);
}

.search__snippet mark {
  padding: 0 1px;
  border-radius: 2px;
  background: var(--warn-soft);
  color: var(--text);
}

.search__foot {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  justify-content: space-between;
  margin: 12px 2px 0;
  font-size: var(--fs-11);
}
</style>
