<script setup lang="ts">
/**
 * GIF selection (`FR-18`, `D-27` changed 2026-12-14): Klipy search now runs in
 * the browser through `gifs.ts`, with the key from `GET /api/config`; a pasted
 * direct GIF link still goes through the server's mirror. A missing key or an
 * unreadable config names the reason instead of showing a blank grid.
 */
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { reportClientEvent } from "../client-events";
import { announce } from "../ui/status";
import { uploadGifUrl, UploadFailure } from "./media";
import GifTile from "./GifTile.vue";
import type { DraftAttachment } from "./types";
import {
  GifSearchError,
  isAllowedGifImageHost,
  loadGifService,
  type GifAttribution,
  type GifItem,
  type GifProvider,
  type GifService,
  type GifUnavailableReason,
} from "./gifs";

const emit = defineEmits<{
  added: [attachment: DraftAttachment, localUrl: string | null];
  close: [];
}>();

const query = ref("");
const items = ref<GifItem[]>([]);
const nextCursor = ref<string | null>(null);
const attribution = ref<GifAttribution | null>(null);
const loading = ref(false);
const loadingMore = ref(false);
const error = ref<string | null>(null);
const addingId = ref<string | null>(null);
const link = ref("");
const linkError = ref<string | null>(null);
const addingLink = ref(false);

const service = ref<GifService | null>(null);
const serviceLoading = ref(true);
const provider = computed<GifProvider | null>(() => service.value?.provider ?? null);
const imageHosts = computed(() => service.value?.imageHosts ?? []);
const searchReady = computed(() => provider.value !== null);

let debounce = 0;
let requestSeq = 0;

const hasResults = computed(() => items.value.length > 0);

const UNAVAILABLE_COPY: Record<GifUnavailableReason, string> = {
  unconfigured: "GIF search isn't configured on this server. Paste a GIF link instead.",
  config_unavailable: "GIF search isn't available on this server yet. Paste a GIF link instead.",
  unsupported_provider: "This server's GIF provider isn't supported. Paste a GIF link instead.",
};

const unavailableMessage = computed(() => {
  const reason = service.value?.reason;
  return reason === undefined || reason === "ready" ? "" : UNAVAILABLE_COPY[reason];
});

async function loadService(force = false): Promise<void> {
  serviceLoading.value = true;
  requestSeq += 1;
  service.value = await loadGifService(force);
  serviceLoading.value = false;
  if (provider.value !== null) {
    await search("");
  }
}

async function search(term: string, cursor?: string): Promise<void> {
  const active = provider.value;
  if (active === null) return;
  const sequence = (requestSeq += 1);
  if (cursor === undefined) {
    loading.value = true;
    items.value = [];
  } else {
    loadingMore.value = true;
  }
  error.value = null;
  try {
    const answer =
      term === ""
        ? await active.trending(cursor ?? null)
        : await active.search(term, cursor ?? null);
    if (sequence !== requestSeq) return;
    items.value = cursor === undefined ? answer.items : [...items.value, ...answer.items];
    nextCursor.value = answer.next;
    attribution.value = answer.attribution;
  } catch (cause) {
    if (sequence !== requestSeq) return;
    reportClientEvent(
      "gif.search_failed",
      cause instanceof GifSearchError ? cause.reason : "unknown",
    );
    error.value =
      cause instanceof GifSearchError
        ? cause.message
        : cause instanceof Error
          ? cause.message
          : "GIF search is unavailable right now.";
  } finally {
    if (sequence === requestSeq) {
      loading.value = false;
      loadingMore.value = false;
    }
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

function previewUrl(item: GifItem): string {
  return isAllowedGifImageHost(item.previewUrl, imageHosts.value) ? item.previewUrl : "";
}

function previewAlt(item: GifItem): string {
  return item.title.trim() === "" ? "GIF" : item.title;
}

async function add(item: GifItem): Promise<void> {
  if (addingId.value !== null) return;
  addingId.value = item.id;
  error.value = null;
  try {
    const draft = await uploadGifUrl(item.url);
    announce("GIF added to your message.");
    emit(
      "added",
      draft,
      isAllowedGifImageHost(item.previewUrl, imageHosts.value) ? item.previewUrl : null,
    );
    emit("close");
  } catch (cause) {
    error.value =
      cause instanceof UploadFailure
        ? cause.message
        : cause instanceof Error
          ? cause.message
          : "That GIF couldn't be added.";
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
  void loadService();
});

onBeforeUnmount(() => {
  clearTimeout(debounce);
  requestSeq += 1;
});
</script>

<template>
  <div class="gif-panel" role="dialog" aria-label="Choose a GIF">
    <div class="gif-panel__head">
      <input
        v-model="query"
        class="input"
        type="search"
        :placeholder="searchReady ? (attribution?.searchPlaceholder ?? 'Search GIFs') : 'GIF search unavailable'"
        aria-label="Search GIFs"
        autocomplete="off"
        :disabled="!searchReady || serviceLoading"
        @input="scheduleSearch"
        @keydown.enter.prevent
      />
      <button type="button" class="gif-panel__close" aria-label="Close GIF picker" @click="emit('close')">×</button>
    </div>

    <p v-if="serviceLoading" class="gif-panel__status muted" role="status">Loading GIF search…</p>

    <div v-else-if="!searchReady" class="gif-panel__unavailable" role="status">
      <p>{{ unavailableMessage }}</p>
      <button type="button" class="button button--quiet" @click="loadService(true)">Retry</button>
    </div>

    <template v-else>
      <p v-if="error" class="gif-panel__error" role="alert">
        {{ error }}
        <button type="button" class="gif-panel__retry" @click="search(query.trim())">Retry</button>
      </p>
      <p v-if="loading" class="gif-panel__status muted" role="status">Searching GIFs…</p>

      <div v-if="hasResults" class="gif-panel__grid">
        <div v-for="item in items" :key="item.id" class="gif-panel__item">
          <GifTile
            variant="preview"
            :url="previewUrl(item)"
            :width="item.width > 0 ? item.width : null"
            :height="item.height > 0 ? item.height : null"
            :alt="previewAlt(item)"
            @open="add(item)"
          />
          <span v-if="addingId === item.id" class="gif-panel__adding">Adding…</span>
        </div>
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
    </template>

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

.gif-panel__unavailable {
  display: flex;
  flex-direction: column;
  gap: 8px;
  align-items: flex-start;
  margin: 6px 0;
  padding: 10px 12px;
  border: 1px dashed var(--line-strong);
  border-radius: var(--radius-md);
  color: var(--text-2);
  font-size: var(--fs-13);
}

.gif-panel__unavailable p {
  margin: 0;
}

.gif-panel__error {
  margin: 6px 0;
  padding: 8px 10px;
  border: 1px solid var(--err);
  border-radius: var(--radius-md);
  background: var(--err-soft);
  font-size: var(--fs-13);
}

.gif-panel__retry {
  margin-left: 6px;
  padding: 1px 8px;
  border: 1px solid var(--err);
  border-radius: var(--radius-pill);
  background: transparent;
  color: var(--err);
  font: inherit;
  font-size: var(--fs-12);
  cursor: pointer;
}

.gif-panel__grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 4px;
}

.gif-panel__item {
  position: relative;
  aspect-ratio: 1;
  min-width: 0;
}

.gif-panel__item :deep(.gif) {
  width: 100%;
  height: 100%;
}

.gif-panel__item :deep(.gif__image) {
  width: 100%;
  height: 100%;
  max-width: none;
  max-height: none;
  object-fit: cover;
}

.gif-panel__adding {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: var(--radius-sm);
  background: var(--overlay);
  color: var(--text);
  font-size: var(--fs-12);
  pointer-events: none;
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
