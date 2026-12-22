<script setup lang="ts">
/**
 * The per-message hover/focus menu (`FR-24`, `FR-25`): a fixed reaction row
 * behind the react button, the full picker behind "More", edit on your own text
 * and delete where the reader may delete. Always in the DOM, revealed by hover
 * or by tabbing into it, so it is keyboard reachable.
 */
import { onBeforeUnmount, ref } from "vue";
import { QUICK_REACTIONS } from "./emoji";
import Icon from "./Icon.vue";
import { PIN_COST, UNPIN_COST } from "./governance";

const props = withDefaults(
  defineProps<{
    canEdit: boolean;
    canDelete: boolean;
    canReadAloud?: boolean;
    canPin?: boolean;
    isPinned?: boolean;
    pinBusy?: boolean;
    align?: "start" | "end";
  }>(),
  { align: "start", canReadAloud: false, canPin: false, isPinned: false, pinBusy: false },
);

const emit = defineEmits<{
  react: [emoji: string];
  more: [];
  edit: [];
  delete: [];
  "read-aloud": [];
  pin: [];
  unpin: [];
}>();

const pinLabel = (): string =>
  props.isPinned
    ? `Unpin message (${UNPIN_COST} tokens)`
    : `Pin message (${PIN_COST} tokens)`;

function onPinClick(): void {
  if (props.isPinned) emit("unpin");
  else emit("pin");
}

const quickOpen = ref(false);

function closeQuick(): void {
  quickOpen.value = false;
  document.removeEventListener("pointerdown", onPointerDown, true);
}

function onPointerDown(event: PointerEvent): void {
  const target = event.target;
  if (target instanceof Element && target.closest(".message-actions")) return;
  closeQuick();
}

function toggleQuick(): void {
  if (quickOpen.value) {
    closeQuick();
    return;
  }
  quickOpen.value = true;
  document.addEventListener("pointerdown", onPointerDown, true);
}

function react(emoji: string): void {
  closeQuick();
  emit("react", emoji);
}

function more(): void {
  closeQuick();
  emit("more");
}

onBeforeUnmount(() => {
  document.removeEventListener("pointerdown", onPointerDown, true);
});
</script>

<template>
  <div
    class="message-actions"
    :class="{ 'message-actions--end': props.align === 'end' }"
    role="group"
    aria-label="Actions for this message"
  >
    <button
      v-if="props.canReadAloud"
      type="button"
      class="message-actions__button"
      aria-label="Read aloud"
      title="Read aloud"
      @click="emit('read-aloud')"
    >
      <Icon name="speaker" :size="16" />
    </button>

    <button
      type="button"
      class="message-actions__button"
      aria-label="Add a reaction"
      aria-haspopup="true"
      :aria-expanded="quickOpen"
      @click="toggleQuick"
    >
      <Icon name="react" :size="16" />
    </button>

    <button
      v-if="props.canPin"
      type="button"
      class="message-actions__button"
      :aria-label="pinLabel()"
      :title="pinLabel()"
      :disabled="props.pinBusy"
      @click="onPinClick"
    >
      <Icon name="pin" :size="16" />
    </button>

    <button
      v-if="props.canEdit"
      type="button"
      class="message-actions__button"
      aria-label="Edit message"
      @click="emit('edit')"
    >
      <Icon name="edit" :size="16" />
    </button>

    <button
      v-if="props.canDelete"
      type="button"
      class="message-actions__button message-actions__button--danger"
      aria-label="Delete message"
      @click="emit('delete')"
    >
      <Icon name="trash" :size="16" />
    </button>

    <div v-if="quickOpen" class="message-actions__quick" role="group" aria-label="Quick reactions">
      <button
        v-for="emoji in QUICK_REACTIONS"
        :key="emoji"
        type="button"
        class="message-actions__emoji"
        :aria-label="`React with ${emoji}`"
        @click="react(emoji)"
      >
        {{ emoji }}
      </button>
      <button type="button" class="message-actions__more" @click="more">More…</button>
    </div>
  </div>
</template>

<style scoped>
.message-actions {
  position: relative;
  display: inline-flex;
  gap: 2px;
  align-items: center;
  padding: 2px;
  border: 1px solid var(--line);
  border-radius: var(--radius-pill);
  background: var(--surface-1);
  box-shadow: 0 1px 2px rgb(0 0 0 / 0.12);
  opacity: 0;
  /* Hidden but still focusable for keyboard users; invisible toolbars must not
     sit over the sticky header and steal its clicks. */
  pointer-events: none;
  transition: opacity var(--dur-2) var(--ease-out);
}

/* Revealed when the message (or the toolbar itself) has hover or focus.
   Touch has no hover: tapping a message focuses its row, which reveals the
   toolbar through `.message-row:focus` instead of pinning it on every row. */
.message-row:hover .message-actions,
.message-row:focus .message-actions,
.message-actions:focus-within,
.message-actions:focus {
  opacity: 1;
  pointer-events: auto;
}

.message-actions__button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border: 0;
  border-radius: var(--radius-pill);
  background: transparent;
  color: var(--text-2);
  cursor: pointer;
}

.message-actions__button:hover:not(:disabled) {
  background: var(--surface-2);
  color: var(--text);
}

.message-actions__button:disabled {
  opacity: 0.5;
  cursor: default;
}

.message-actions__button--danger:hover {
  color: var(--err);
}

.message-actions__quick {
  position: absolute;
  left: 0;
  bottom: calc(100% + 6px);
  z-index: 25;
  display: flex;
  gap: 2px;
  align-items: center;
  padding: 4px;
  border: 1px solid var(--line);
  border-radius: var(--radius-pill);
  background: var(--surface-1);
  box-shadow: var(--shadow-modal);
}

.message-actions--end .message-actions__quick {
  left: auto;
  right: 0;
}

.message-actions__emoji {
  width: 32px;
  height: 32px;
  border: 0;
  border-radius: var(--radius-pill);
  background: transparent;
  font-size: 18px;
  line-height: 1;
  cursor: pointer;
}

.message-actions__emoji:hover {
  background: var(--surface-2);
}

.message-actions__more {
  padding: 4px 10px;
  border: 0;
  border-radius: var(--radius-pill);
  background: transparent;
  color: var(--text-2);
  font: inherit;
  font-size: var(--fs-12);
  white-space: nowrap;
  cursor: pointer;
}

.message-actions__more:hover {
  background: var(--surface-2);
  color: var(--text);
}
</style>
