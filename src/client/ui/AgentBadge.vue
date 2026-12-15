<script setup lang="ts">
/**
 * The small "Agent" marker used in the directory, profile card and message
 * author line. Text is supplied by the caller; the pill is decorative.
 */
defineProps<{ label?: string }>();
</script>

<template>
  <span class="agent-badge">{{ label ?? "Agent" }}</span>
</template>

<style scoped>
.agent-badge {
  display: inline-flex;
  flex: none;
  align-items: center;
  padding: 0 6px;
  border: 1px solid var(--accent);
  border-radius: var(--radius-pill);
  background: var(--accent-soft);
  color: var(--text);
  font-size: 10px;
  font-weight: var(--fw-600);
  line-height: 1.6;
  letter-spacing: 0.04em;
  vertical-align: middle;
  white-space: nowrap;
}
</style>
