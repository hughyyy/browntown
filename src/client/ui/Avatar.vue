<script setup lang="ts">
/**
 * Avatar with an optional presence dot (`FR-5`, `FR-9`). The image is
 * decorative: the display name sits next to it in every caller, so the alt is
 * empty and only the presence state carries text for assistive tech.
 */
import { computed } from "vue";
import type { Presence } from "../../shared/types";

const props = withDefaults(
  defineProps<{
    url: string | null;
    name: string;
    size?: number;
    presence?: Presence | null;
  }>(),
  { size: 32, presence: null },
);

const PRESENCE_LABELS: Record<Presence, string> = {
  online: "Online",
  away: "Away",
  offline: "Offline",
};

const initials = computed(() => {
  const words = props.name.trim().split(/\s+/).filter(Boolean);
  const letters = words.slice(0, 2).map((word) => [...word][0] ?? "");
  return (letters.join("") || "?").toUpperCase();
});
</script>

<template>
  <span class="avatar" :style="{ '--avatar-size': `${size}px` }">
    <img v-if="url" class="avatar__image" :src="url" alt="" :width="size" :height="size" />
    <span v-else class="avatar__initials" aria-hidden="true">{{ initials }}</span>
    <span v-if="presence" class="avatar__presence" :data-presence="presence">
      <span class="visually-hidden">{{ PRESENCE_LABELS[presence] }}</span>
    </span>
  </span>
</template>

<style scoped>
.avatar {
  position: relative;
  display: inline-flex;
  flex: none;
  width: var(--avatar-size);
  height: var(--avatar-size);
  border-radius: var(--radius-pill);
  background: var(--surface-2);
  color: var(--text-2);
  align-items: center;
  justify-content: center;
  font-size: calc(var(--avatar-size) * 0.36);
  font-weight: var(--fw-600);
  line-height: 1;
  overflow: visible;
}

.avatar__image,
.avatar__initials {
  width: 100%;
  height: 100%;
  border-radius: inherit;
  object-fit: cover;
}

.avatar__initials {
  display: flex;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--line);
  user-select: none;
}

.avatar__presence {
  position: absolute;
  right: -1px;
  bottom: -1px;
  width: calc(var(--avatar-size) * 0.34);
  height: calc(var(--avatar-size) * 0.34);
  min-width: 10px;
  min-height: 10px;
  border-radius: var(--radius-pill);
  border: 2px solid var(--surface-1);
  background: var(--text-3);
}

.avatar__presence[data-presence="online"] {
  background: var(--ok);
}

.avatar__presence[data-presence="away"] {
  background: var(--warn);
}
</style>
