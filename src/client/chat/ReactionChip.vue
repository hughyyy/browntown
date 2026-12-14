<script setup lang="ts">
/**
 * One reaction chip (`FR-25`): emoji, count, and — on hover or keyboard focus —
 * the people behind the count with their avatars. The button toggles this
 * reader's reaction.
 */
import { computed } from "vue";
import Avatar from "../ui/Avatar.vue";
import { findEmoji } from "./emoji";
import type { KnownPerson } from "./types";

const props = defineProps<{
  emoji: string;
  count: number;
  mine: boolean;
  users: KnownPerson[];
  tooltipId: string;
}>();

const emit = defineEmits<{ toggle: [emoji: string] }>();

const names = computed(() => props.users.map((user) => user.displayName).join(", "));
const label = computed(() => {
  const entry = findEmoji(props.emoji);
  const word = entry?.name ?? props.emoji;
  return `${word} reaction, ${props.count} ${props.count === 1 ? "person" : "people"}${props.mine ? ", including you" : ""}`;
});
</script>

<template>
  <span class="chip-wrap">
    <button
      type="button"
      class="chip"
      :class="{ 'chip--mine': mine }"
      :aria-pressed="mine"
      :aria-label="label"
      :aria-describedby="tooltipId"
      @click="emit('toggle', emoji)"
    >
      <span class="chip__emoji" aria-hidden="true">{{ emoji }}</span>
      <span class="chip__count">{{ count }}</span>
    </button>
    <span :id="tooltipId" class="chip__tip" role="tooltip">
      <span class="chip__tip-avatars" aria-hidden="true">
        <Avatar
          v-for="user in users.slice(0, 4)"
          :key="user.id"
          :url="user.avatarUrl"
          :name="user.displayName"
          :size="20"
        />
      </span>
      <span class="chip__tip-names">{{ names }}</span>
    </span>
  </span>
</template>

<style scoped>
.chip-wrap {
  position: relative;
  display: inline-flex;
}

.chip {
  display: inline-flex;
  gap: 4px;
  align-items: center;
  padding: 2px 8px;
  border: 1px solid var(--line);
  border-radius: var(--radius-pill);
  background: var(--surface-2);
  color: var(--text);
  font: inherit;
  font-size: var(--fs-13);
  line-height: 1.5;
  cursor: pointer;
}

.chip:hover {
  border-color: var(--line-strong);
}

.chip--mine {
  border-color: var(--accent);
  background: var(--surface-3);
}

.chip__emoji {
  font-size: 14px;
}

.chip__count {
  font-variant-numeric: tabular-nums;
  color: var(--text-2);
}

.chip--mine .chip__count {
  color: var(--text);
}

.chip__tip {
  position: absolute;
  bottom: calc(100% + 6px);
  left: 0;
  z-index: 20;
  display: none;
  flex-direction: column;
  gap: 6px;
  max-width: 240px;
  padding: 8px 10px;
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--surface-1);
  box-shadow: var(--shadow-modal);
  font-size: var(--fs-12);
  color: var(--text);
}

.chip-wrap:hover .chip__tip,
.chip-wrap:focus-within .chip__tip {
  display: flex;
}

.chip__tip-avatars {
  display: flex;
  gap: 2px;
}

.chip__tip-names {
  overflow-wrap: anywhere;
}
</style>
