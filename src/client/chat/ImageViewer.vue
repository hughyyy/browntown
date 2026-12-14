<script setup lang="ts">
/**
 * The image lightbox (`FR-17`, `FR-18`): full-size image or animated GIF, arrows
 * within the message's media, Escape, a focus-trapped native dialog, and alt
 * text that names the sender.
 */
import { computed, ref } from "vue";
import DialogShell from "./DialogShell.vue";
import Icon from "./Icon.vue";

export interface ViewerItem {
  url: string;
  alt: string;
  kind: "image" | "gif";
}

const props = defineProps<{ items: ViewerItem[]; startIndex: number }>();
const emit = defineEmits<{ close: [] }>();

const index = ref(Math.min(Math.max(props.startIndex, 0), Math.max(props.items.length - 1, 0)));

const current = computed<ViewerItem | null>(() => props.items[index.value] ?? null);
const many = computed(() => props.items.length > 1);

function previous(): void {
  if (!many.value) return;
  index.value = (index.value - 1 + props.items.length) % props.items.length;
}

function next(): void {
  if (!many.value) return;
  index.value = (index.value + 1) % props.items.length;
}
</script>

<template>
  <DialogShell labelledby="image-viewer-heading" @close="emit('close')" @keydown.left.prevent="previous" @keydown.right.prevent="next">
    <h2 id="image-viewer-heading" class="visually-hidden">Image viewer</h2>

    <div v-if="current !== null" class="viewer">
      <div class="viewer__stage">
        <button
          v-if="many"
          type="button"
          class="viewer__nav viewer__nav--prev"
          aria-label="Previous image"
          @click="previous"
        >
          <Icon name="chevron-left" :size="24" />
        </button>

        <img class="viewer__image" :src="current.url" :alt="current.alt" decoding="async" />

        <button
          v-if="many"
          type="button"
          class="viewer__nav viewer__nav--next"
          aria-label="Next image"
          @click="next"
        >
          <Icon name="chevron-right" :size="24" />
        </button>
      </div>

      <div class="viewer__foot">
        <p class="viewer__caption">
          {{ current.alt }}
          <span v-if="current.kind === 'gif'" class="viewer__kind">GIF</span>
          <span v-if="many" class="viewer__count"> · {{ index + 1 }} of {{ items.length }}</span>
        </p>
        <button type="button" class="button button--quiet" data-autofocus @click="emit('close')">
          Close
        </button>
      </div>
    </div>
  </DialogShell>
</template>

<style scoped>
.viewer {
  display: flex;
  flex-direction: column;
  gap: 12px;
  width: min(920px, calc(100vw - 40px));
  max-height: calc(100vh - 48px);
  padding: 16px;
}

.viewer__stage {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 120px;
  background: var(--surface-2);
  border-radius: var(--radius-lg);
  overflow: hidden;
}

.viewer__image {
  display: block;
  max-width: 100%;
  max-height: min(70vh, 720px);
  object-fit: contain;
}

.viewer__nav {
  position: absolute;
  top: 50%;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 40px;
  height: 40px;
  border: 1px solid var(--line);
  border-radius: var(--radius-pill);
  background: var(--surface-1);
  color: var(--text);
  transform: translateY(-50%);
  cursor: pointer;
}

.viewer__nav:hover {
  background: var(--surface-3);
}

.viewer__nav--prev {
  left: 8px;
}

.viewer__nav--next {
  right: 8px;
}

.viewer__foot {
  display: flex;
  gap: 12px;
  align-items: center;
  justify-content: space-between;
}

.viewer__caption {
  margin: 0;
  font-size: var(--fs-13);
  color: var(--text-2);
}

.viewer__kind,
.viewer__count {
  margin-left: 4px;
  font-size: var(--fs-12);
}

@media (max-width: 640px) {
  .viewer__nav {
    width: 34px;
    height: 34px;
  }
}
</style>
