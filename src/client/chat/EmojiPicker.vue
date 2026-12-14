<script setup lang="ts">
/**
 * The emoji picker (`FR-16`): a recently-used row, category groups, and a
 * search field that matches names and keywords. Platform font, no images.
 */
import { computed, ref } from "vue";
import {
  CATEGORY_LABELS,
  EMOJI,
  findEmoji,
  recentEmoji,
  rememberEmoji,
  searchEmoji,
  type EmojiCategory,
  type EmojiEntry,
} from "./emoji";

const emit = defineEmits<{ select: [char: string]; close: [] }>();

const search = ref("");
const recents = ref<string[]>(recentEmoji());

const filtered = computed<EmojiEntry[]>(() => searchEmoji(search.value));
const searching = computed(() => search.value.trim() !== "");

const grouped = computed<{ category: EmojiCategory; items: EmojiEntry[] }[]>(() => {
  const order = Object.keys(CATEGORY_LABELS) as EmojiCategory[];
  const map = new Map<EmojiCategory, EmojiEntry[]>();
  for (const entry of filtered.value) {
    const list = map.get(entry.category);
    if (list === undefined) map.set(entry.category, [entry]);
    else list.push(entry);
  }
  return order
    .map((category) => ({ category, items: map.get(category) ?? [] }))
    .filter((group) => group.items.length > 0);
});

function choose(char: string): void {
  rememberEmoji(char);
  recents.value = recentEmoji();
  emit("select", char);
}

function recentEntries(): EmojiEntry[] {
  return recents.value
    .map((char) => findEmoji(char))
    .filter((entry): entry is EmojiEntry => entry !== undefined);
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === "Escape") {
    event.stopPropagation();
    emit("close");
  }
}
</script>

<template>
  <div class="emoji-picker" role="dialog" aria-label="Emoji picker" @keydown="onKeydown">
    <div class="emoji-picker__search">
      <input
        v-model="search"
        class="input"
        type="search"
        placeholder="Search emoji"
        aria-label="Search emoji"
        autocomplete="off"
        data-autofocus
        @keydown.enter.prevent
      />
      <button type="button" class="emoji-picker__close" aria-label="Close emoji picker" @click="emit('close')">
        ×
      </button>
    </div>

    <div v-if="!searching && recentEntries().length > 0" class="emoji-picker__group">
      <h3 class="emoji-picker__heading">Recent</h3>
      <div class="emoji-picker__grid">
        <button
          v-for="entry in recentEntries()"
          :key="`recent-${entry.char}`"
          type="button"
          class="emoji-picker__emoji"
          :aria-label="entry.name"
          :title="entry.name"
          @click="choose(entry.char)"
        >
          {{ entry.char }}
        </button>
      </div>
    </div>

    <div v-for="group in grouped" :key="group.category" class="emoji-picker__group">
      <h3 class="emoji-picker__heading">{{ CATEGORY_LABELS[group.category] }}</h3>
      <div class="emoji-picker__grid">
        <button
          v-for="entry in group.items"
          :key="`${group.category}-${entry.char}`"
          type="button"
          class="emoji-picker__emoji"
          :aria-label="entry.name"
          :title="entry.name"
          @click="choose(entry.char)"
        >
          {{ entry.char }}
        </button>
      </div>
    </div>

    <p v-if="filtered.length === 0" class="emoji-picker__empty muted">No emoji match “{{ search }}”.</p>
    <p class="visually-hidden" role="status">
      {{ searching ? `${filtered.length} emoji found` : `${EMOJI.length} emoji available` }}
    </p>
  </div>
</template>

<style scoped>
.emoji-picker {
  display: flex;
  flex-direction: column;
  width: min(360px, calc(100vw - 32px));
  max-height: min(420px, 60vh);
  overflow-y: auto;
  padding: 12px;
  border: 1px solid var(--line);
  border-radius: var(--radius-lg);
  background: var(--surface-1);
  box-shadow: var(--shadow-modal);
}

.emoji-picker__search {
  display: flex;
  gap: 6px;
  align-items: center;
  margin-bottom: 8px;
}

.emoji-picker__close {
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

.emoji-picker__group {
  margin-bottom: 8px;
}

.emoji-picker__heading {
  margin: 4px 0 4px 4px;
  font-size: var(--fs-12);
  font-weight: var(--fw-600);
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--text-2);
}

.emoji-picker__grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(34px, 1fr));
  gap: 2px;
}

.emoji-picker__emoji {
  width: 100%;
  aspect-ratio: 1;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  font-size: 20px;
  line-height: 1;
  cursor: pointer;
}

.emoji-picker__emoji:hover {
  background: var(--surface-2);
}

.emoji-picker__empty {
  margin: 12px 4px;
  font-size: var(--fs-13);
}
</style>
