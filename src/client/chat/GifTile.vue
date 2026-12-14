<script setup lang="ts">
/**
 * An inline GIF (`FR-18`). It animates while the conversation is being read and
 * swaps to a still frame captured at load while the image viewer is open, so
 * the note behind the lightbox stops moving.
 */
import { inject, onBeforeUnmount, ref } from "vue";
import Icon from "./Icon.vue";
import { VIEWER_OPEN } from "./viewer-context";

const props = defineProps<{
  url: string;
  width: number | null;
  height: number | null;
  alt: string;
}>();

const emit = defineEmits<{ open: [] }>();

const viewer = inject(VIEWER_OPEN, null);
const image = ref<HTMLImageElement | null>(null);
const poster = ref<string | null>(null);

let cancelled = false;

function captureStill(): void {
  if (cancelled || poster.value !== null) return;
  const element = image.value;
  if (element === null || !element.complete || element.naturalWidth === 0) return;
  const scale = Math.min(1, 480 / element.naturalWidth);
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(element.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(element.naturalHeight * scale));
  const context = canvas.getContext("2d");
  if (context === null) return;
  try {
    context.drawImage(element, 0, 0, canvas.width, canvas.height);
    poster.value = canvas.toDataURL("image/webp", 0.82);
  } catch {
    // A decode failure only costs the pause frame.
  }
}

onBeforeUnmount(() => {
  cancelled = true;
});
</script>

<template>
  <button
    type="button"
    class="gif"
    :class="{ 'gif--portrait': width !== null && height !== null && height > width }"
    :aria-label="`Open ${alt}`"
    @click="emit('open')"
  >
    <img
      v-if="viewer !== true || poster === null"
      ref="image"
      class="gif__image"
      :src="props.url"
      :alt="props.alt"
      :width="props.width ?? undefined"
      :height="props.height ?? undefined"
      loading="lazy"
      decoding="async"
      @load="captureStill"
    />
    <img v-else class="gif__image" :src="poster" :alt="props.alt" decoding="async" />
    <span class="gif__badge">GIF<Icon name="image" :size="12" /></span>
  </button>
</template>

<style scoped>
.gif {
  position: relative;
  display: block;
  padding: 0;
  border: 0;
  border-radius: var(--radius-md);
  background: var(--surface-2);
  overflow: hidden;
  cursor: zoom-in;
  line-height: 0;
}

.gif__image {
  display: block;
  width: 100%;
  max-width: 320px;
  max-height: 320px;
  object-fit: cover;
}

.gif--portrait .gif__image {
  max-width: 220px;
}

.gif__badge {
  position: absolute;
  right: 6px;
  bottom: 6px;
  display: inline-flex;
  gap: 4px;
  align-items: center;
  padding: 2px 6px;
  border-radius: var(--radius-sm);
  background: rgb(0 0 0 / 0.62);
  color: #fff;
  font-size: 10px;
  font-weight: var(--fw-600);
  letter-spacing: 0.04em;
  line-height: 1.4;
}
</style>
