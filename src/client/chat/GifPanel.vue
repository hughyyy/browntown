<script setup lang="ts">
/**
 * GIF selection (`FR-18`): Klipy search behind the server's adapter, plus a
 * pasted direct GIF link the server mirrors. The key never reaches the client;
 * previews are hotlinked because Klipy's terms forbid proxying their media.
 */
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { ApiError, isAbortError, request } from "../api";
import { announce } from "../ui/status";
import { uploadGifUrl, UploadFailure } from "./media";
import type { DraftAttachment, GifItem, GifPage } from "./types";

const emit = defineEmits<{ added: [attachment: DraftAttachment, localUrl: string | null]; close: [] }>();

const query = ref("");
const items = ref<GifItem[]>([]);
const nextCursor = ref<string | null>(null);
const attribution = ref<GifPage["attribution"] | null>(null);
const loading = ref(false);
const loadingMore = ref(false);
const error = ref<string | null>(null);
const addingId = ref<string | null>(null);
const link = ref("");
const linkError = ref<string | null>(null);
const addingLink = ref(false);

let debounce = 0;
let inFlight: AbortController | null = null;

const hasResults = computed(() => items.value.length > 0);

async function search(term: string, cursor?: string): Promise<void> {
  inFlight?.abort();
  const own = new AbortController();
  inFlight = own;
  if (cursor === undefined) {
    loading.value = true;
    items.value = [];
  } else {
    loadingMore.value = true;
  }
  error.value = null;
  try {
    const suffix = new URLSearchParams();
    if (term !== "") suffix.set("q", term);
    if (cursor !== undefined) suffix.set("cursor", cursor);
    const answer = await request<GifPage>(`/api/gifs/search?${suffix.toString()}`, {
      signal: own.signal,
    });
    items.value = cursor === undefined ? answer.items : [...items.value, ...answer.items];
    nextCursor.value = answer.next;
    attribution.value = answer.attribution;
  } catch (cause) {
    if (isAbortError(cause)) return;
    if (cause instanceof ApiError && cause.code === "gif_search_unavailable") {
      error.value = "GIF search isn't configured on this server. Paste a GIF link instead.";
    } else {
      error.value = cause instanceof Error ? cause.message : "GIF search is unavailable.";
    }
  } finally {
    if (cursor === undefined) loading.value = false;
    loadingMore.value = false;
  }
}

function scheduleSearch(): void {
  clearTimeout(debounce);
  debounce = window.setTimeout(() => void search(query.value.trim()), 300);
}

function loadMore(): void {
  if (nextCursor.value === null) return;
  void search(query.value.trim(), nextCursor.value);
}

async function add(item: GifItem): Promise<void> {
  if (addingId.value !== null) return;
  addingId.value = item.id;
  error.value = null;
  try {
    const draft = await uploadGifUrl(item.url);
    announce("GIF added to your message.");
    emit("added", draft, item.previewUrl);
    emit("close");
  } catch (cause) {
    error.value =
      cause instanceof UploadFailure ? cause.message : cause instanceof Error ? cause.message : "That GIF couldn't be added.";
  } finally {
    addingId.value = null;
  }
}

async function addLink(): Promise<void> {
  const url = link.value.trim();
  if (url === "" || addingLink.value) return;
  if (!/^https?:\/\//i.test(url)) {
    linkError.value = "Paste an https link to a GIF.";
    return;
  }
  addingLink.value = true;
  linkError.value = null;
  try {
    const draft = await uploadGifUrl(url);
    announce("GIF added to your message.");
    emit("added", draft, null);
    emit("close");
  } catch (cause) {
    linkError.value = cause instanceof Error ? cause.message : "That link couldn't be added.";
  } finally {
    addingLink.value = false;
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
  <div class="gif-panel" role="dialog" aria-label="Choose a GIF">
    <div class="gif-panel__head">
      <input
        v-model="query"
        class="input"
        type="search"
        :placeholder="attribution?.searchPlaceholder ?? 'Search GIFs'"
        aria-label="Search GIFs"
        autocomplete="off"
        @input="scheduleSearch"
        @keydown.enter.prevent
      />
      <button type="button" class="gif-panel__close" aria-label="Close GIF picker" @click="emit('close')">×</button>
    </div>

    <p v-if="error" class="gif-panel__error" role="alert">{{ error }}</p>
    <p v-if="loading" class="gif-panel__status muted" role="status">Searching GIFs…</p>

    <div v-if="hasResults" class="gif-panel__grid">
      <button
        v-for="item in items"
        :key="item.id"
        type="button"
        class="gif-panel__item"
        :aria-label="`Add ${item.title || 'GIF'}`"
        :disabled="addingId !== null"
        @click="add(item)"
      >
        <img :src="item.previewUrl" :alt="item.title" loading="lazy" decoding="async" />
        <span v-if="addingId === item.id" class="gif-panel__adding">Adding…</span>
      </button>
    </div>
    <p v-else-if="!loading && !error" class="gif-panel__status muted">
      {{ query.trim() === "" ? "No trending GIFs right now." : "No GIFs match that search." }}
    </p>

    <button
      v-if="nextCursor !== null"
      type="button"
      class="gif-panel__more"
      :disabled="loadingMore"
      @click="loadMore"
    >
      {{ loadingMore ? "Loading…" : "More GIFs" }}
    </button>

    <p v-if="attribution" class="gif-panel__attribution muted">{{ attribution.poweredBy }}</p>

    <div class="gif-panel__link">
      <label class="gif-panel__link-label" for="gif-link">Or paste a GIF link</label>
      <div class="gif-panel__link-row">
        <input
          id="gif-link"
          v-model="link"
          class="input"
          type="url"
          inputmode="url"
          placeholder="https://example.com/funny.gif"
          autocomplete="off"
          @keydown.enter.prevent="addLink"
        />
        <button type="button" class="button" :disabled="addingLink || link.trim() === ''" @click="addLink">
          {{ addingLink ? "Adding…" : "Add" }}
        </button>
      </div>
      <p v-if="linkError" class="gif-panel__error" role="alert">{{ linkError }}</p>
    </div>
  </div>
</template>

<style scoped>
.gif-panel {
  display: flex;
  flex-direction: column;
  width: min(420px, calc(100vw - 32px));
  max-height: min(520px, 70vh);
  overflow-y: auto;
  padding: 12px;
  border: 1px solid var(--line);
  border-radius: var(--radius-lg);
  background: var(--surface-1);
  box-shadow: var(--shadow-modal);
}

.gif-panel__head {
  display: flex;
  gap: 6px;
  align-items: center;
  margin-bottom: 8px;
}

.gif-panel__close {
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

.gif-panel__status {
  margin: 6px 0;
  font-size: var(--fs-13);
}

.gif-panel__error {
  margin: 6px 0;
  padding: 8px 10px;
  border: 1px solid var(--err);
  border-radius: var(--radius-md);
  background: var(--err-soft);
  font-size: var(--fs-13);
}

.gif-panel__grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 4px;
}

.gif-panel__item {
  position: relative;
  padding: 0;
  border: 0;
  border-radius: var(--radius-sm);
  background: var(--surface-2);
  overflow: hidden;
  aspect-ratio: 1;
  cursor: pointer;
}

.gif-panel__item img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.gif-panel__item:disabled {
  cursor: progress;
}

.gif-panel__adding {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--overlay);
  color: var(--text);
  font-size: var(--fs-12);
}

.gif-panel__more {
  align-self: center;
  margin-top: 8px;
  padding: 4px 12px;
  border: 1px solid var(--line);
  border-radius: var(--radius-pill);
  background: transparent;
  color: var(--text-2);
  font: inherit;
  font-size: var(--fs-12);
  cursor: pointer;
}

.gif-panel__attribution {
  margin: 6px 0 0;
  font-size: var(--fs-11);
  text-align: center;
}

.gif-panel__link {
  margin-top: 10px;
  padding-top: 10px;
  border-top: 1px solid var(--line);
}

.gif-panel__link-label {
  display: block;
  margin-bottom: 4px;
  font-size: var(--fs-12);
  font-weight: var(--fw-600);
  color: var(--text-2);
}

.gif-panel__link-row {
  display: flex;
  gap: 6px;
}
</style>
