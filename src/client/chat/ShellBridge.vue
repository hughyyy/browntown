<script setup lang="ts">
/**
 * Hands `AppShell`'s injected controls to the chat root.
 *
 * `AppShell` provides `SHELL_KEY` to its slot content; components rendered
 * inside a slot can inject it, but the component that *renders* `AppShell` (the
 * chat root) sits above that provider. This zero-visual component lives in the
 * default slot, takes the injected API and emits it upward, so the chat root can
 * move between panes (`show('thread')`) after opening a conversation.
 */
import { onBeforeUnmount, onMounted } from "vue";
import { useShell, type ShellApi } from "../layout/shell";

const emit = defineEmits<{ ready: [api: ShellApi | null] }>();

const shell = useShell();

onMounted(() => emit("ready", shell));
onBeforeUnmount(() => emit("ready", null));
</script>

<template>
  <span class="visually-hidden" aria-hidden="true"></span>
</template>
