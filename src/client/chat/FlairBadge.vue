<script setup lang="ts">
/**
 * A user's effective flair (`FR-58`), fetched once through the shared cache.
 * Suppressed flairs render nothing; a temporary override replaces the label.
 */
import { computed, watch } from "vue";
import { ensureFlair, flairs } from "./governance";

const props = defineProps<{ userId: number }>();

watch(
  () => props.userId,
  (id) => {
    if (id > 0) void ensureFlair(id);
  },
  { immediate: true },
);

const view = computed(() => flairs[props.userId]);
const label = computed(() => view.value?.effective ?? null);
const hint = computed(() => {
  const current = view.value;
  if (current === null || current === undefined) return "";
  if (current.override !== null) return "Flair (temporary override)";
  if (current.suppressedUntil !== null) return "Flair (suppressed)";
  return "Flair";
});
</script>

<template>
  <span v-if="label !== null" class="flair-badge" :title="hint">{{ label }}</span>
</template>

<style scoped>
.flair-badge {
  display: inline-block;
  max-width: 12ch;
  padding: 1px 6px;
  overflow: hidden;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-pill);
  background: var(--surface-2);
  color: var(--text-2);
  font-size: var(--fs-11);
  font-weight: var(--fw-600);
  line-height: 1.4;
  text-overflow: ellipsis;
  white-space: nowrap;
  vertical-align: middle;
}
</style>
