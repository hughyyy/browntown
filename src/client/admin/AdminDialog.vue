<script setup lang="ts">
/**
 * A native modal for the admin console's confirmations and copyable links.
 * The platform supplies the focus trap, Escape and backdrop; this restores
 * focus to the control that opened it.
 */
import { onBeforeUnmount, onMounted, ref } from "vue";

const props = defineProps<{
  labelledby: string;
  /** The control that opened the dialog; restored even if it never held focus. */
  returnFocus?: HTMLElement | null;
}>();
const emit = defineEmits<{ close: [] }>();

const dialog = ref<HTMLDialogElement | null>(null);
let previousFocus: HTMLElement | null = null;

onMounted(() => {
  previousFocus =
    props.returnFocus ??
    (document.activeElement instanceof HTMLElement ? document.activeElement : null);
  const element = dialog.value;
  if (element === null) return;
  if (!element.open) element.showModal();
  const target =
    element.querySelector<HTMLElement>("[data-autofocus]") ??
    element.querySelector<HTMLElement>("input, button, textarea, select");
  target?.focus();
});

onBeforeUnmount(() => {
  const element = dialog.value;
  if (element?.open) element.close();
  const target = props.returnFocus ?? previousFocus;
  if (target === null) return;
  // The platform removes the modal after this hook; restore on the next frame.
  requestAnimationFrame(() => {
    if (target.isConnected) {
      target.focus();
      return;
    }
    // A mutation may have replaced the row (and its button) while the dialog was open.
    const fallback = document.querySelector<HTMLElement>(
      ".admin-page__header button:not(:disabled)",
    );
    fallback?.focus();
  });
});

function onBackdrop(event: MouseEvent): void {
  if (event.target === dialog.value) emit("close");
}
</script>

<template>
  <dialog
    ref="dialog"
    class="admin-dialog"
    :aria-labelledby="props.labelledby"
    @cancel.prevent="emit('close')"
    @click="onBackdrop"
  >
    <slot />
  </dialog>
</template>

<style scoped>
.admin-dialog {
  max-width: calc(100vw - 32px);
  max-height: calc(100vh - 48px);
  padding: 0;
  border: 1px solid var(--line);
  border-radius: var(--radius-xl);
  background: var(--surface-1);
  color: var(--text);
  box-shadow: var(--shadow-modal);
}

.admin-dialog::backdrop {
  background: var(--overlay);
}
</style>
