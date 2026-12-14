<script setup lang="ts">
/**
 * A GIF tile (`FR-18`). Two jobs:
 *
 * - `message`: the sent GIF animates while the conversation is read and swaps
 *   to a still frame captured at load while the image viewer is open.
 * - `preview`: the picker's result tile, showing the Klipy thumbnail the browser
 *   fetched (or a plain "GIF" block when the host is not allowed or the image
 *   does not load). No viewer or pause machinery runs in this mode.
 */
import { computed, inject, onBeforeUnmount, ref } from "vue";
import Icon from "./Icon.vue";
import { VIEWER_OPEN } from "./viewer-context";

const props = withDefaults(
  defineProps<{
    url: string;
    width: number | null;
    height: number | null;
    alt: string;
    variant?: "message" | "preview";
  }>(),
  { variant: "message" },
);

const emit = defineEmits<{ open: [] }>();

const picker = computed(() => props.variant === "preview");
const viewer = inject(VIEWER_OPEN, null);
const image = ref<HTMLImageElement | null>(null);
const poster = ref<string | null>(null);

let cancelled = false;

function captureStill(): void {
  if (picker.value || cancelled || poster.value !== null) return;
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
    :class="{
      'gif--portrait': !picker && width !== null && height !== null && height > width,
      'gif--preview': picker,
    }"
    :aria-label="picker ? `Add ${props.alt}` : `Open ${props.alt}`"
    @click="emit('open')"
  >
    <template v-if="picker">
      <img
        v-if="props.url !== ''"
        class="gif__image"
        :src="props.url"
        :alt="props.alt"
        :width="props.width ?? undefined"
        :height="props.height ?? undefined"
        loading="lazy"
        decoding="async"
      />
      <span v-else class="gif__empty">GIF</span>
    </template>
    <template v-else>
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
    </template>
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

.gif--preview {
  width: 100%;
  height: 100%;
  border-radius: var(--radius-sm);
  cursor: pointer;
}

.gif--preview .gif__image {
  width: 100%;
  height: 100%;
  max-width: none;
  max-height: none;
  object-fit: cover;
}

.gif__empty {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  font-size: var(--fs-12);
  font-weight: var(--fw-600);
  color: var(--text-2);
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
