<script setup lang="ts">
/**
 * Modal base for the chat surface's dialogs (delete confirm, search, image
 * viewer, new group, reaction picker). A native `<dialog>` supplies Escape,
 * focus trapping and the backdrop; this adds focus return and a labelled
 * landmark. Content decides its own focus target via `data-autofocus`.
 */
import { onBeforeUnmount, onMounted, ref } from "vue";

const props = withDefaults(
  defineProps<{ labelledby: string; dismissible?: boolean }>(),
  { dismissible: true },
);

const emit = defineEmits<{ close: [] }>();

const dialog = ref<HTMLDialogElement | null>(null);
let previousFocus: HTMLElement | null = null;

onMounted(() => {
  previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const element = dialog.value;
  if (element === null) return;
  if (!element.open) element.showModal();
  const target =
    element.querySelector<HTMLElement>("[data-autofocus]") ??
    element.querySelector<HTMLElement>("input, button, textarea, select");
  target?.focus();
});

onBeforeUnmount(() => {
  previousFocus?.focus();
});

function close(): void {
  emit("close");
}

function onCancel(event: Event): void {
  if (!props.dismissible) {
    event.preventDefault();
    return;
  }
  emit("close");
}

/** A click on the dialog element itself (not its content) is a backdrop click. */
function onBackdrop(event: MouseEvent): void {
  if (!props.dismissible) return;
  if (event.target === dialog.value) emit("close");
}
</script>

<template>
  <dialog
    ref="dialog"
    class="dialog-shell"
    :aria-labelledby="labelledby"
    @cancel="onCancel"
    @close="close"
    @click="onBackdrop"
  >
    <slot />
  </dialog>
</template>

<style scoped>
.dialog-shell {
  padding: 0;
  border: 1px solid var(--line);
  border-radius: var(--radius-xl);
  background: var(--surface-1);
  color: var(--text);
  box-shadow: var(--shadow-modal);
  max-width: calc(100vw - 24px);
  max-height: calc(100vh - 48px);
}

.dialog-shell::backdrop {
  background: var(--overlay);
}
</style>
