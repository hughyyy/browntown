<script setup lang="ts">
/**
 * The message pane (`FR-15`, `FR-23`, `FR-34`).
 *
 * - Groups messages by author within five minutes, with day separators in the
 *   reader's local time.
 * - Pages older history upward on scroll or from the explicit button, keeping
 *   the scroll anchor steady.
 * - Draws the unread divider once, from the summary's unread count, opens at it,
 *   and offers "jump to latest"/"N new messages".
 * - Focuses a message after a search hit and flashes it.
 * - Is a real list; new arrivals are announced politely. Paged-in history is
 *   rendered with `aria-live=off` so fifty old messages are not read aloud.
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import type { MessageView } from "./types";
import MessageItem from "./MessageItem.vue";
import PendingMessage from "./PendingMessage.vue";
import type { ViewerItem } from "./ImageViewer.vue";
import type { PendingMessage as PendingEntry } from "./types";
import { dayKey, dayLabel } from "./present";
import { useChat } from "./store";

const props = defineProps<{
  conversationId: number;
  meId: number;
  amAdmin: boolean;
  title: string;
}>();

const emit = defineEmits<{
  "open-image": [items: ViewerItem[], index: number];
  profile: [userId: number];
  "open-picker": [messageId: number];
}>();

interface DayRow {
  kind: "day";
  key: string;
  label: string;
}
interface DividerRow {
  kind: "divider";
  key: string;
  count: number;
}
interface MessageRow {
  kind: "message";
  key: string;
  message: MessageView;
  grouped: boolean;
  showName: boolean;
}
interface PendingRow {
  kind: "pending";
  key: string;
  pending: PendingEntry;
}
type Row = DayRow | DividerRow | MessageRow | PendingRow;

const chat = useChat();

const listEl = ref<HTMLOListElement | null>(null);
const scroller = ref<HTMLElement | null>(null);
const ariaLive = ref<"polite" | "off">("polite");
const dividerInView = ref(true);
const loadingMore = ref(false);
const newPillCount = ref(0);
let highlightTimer = 0;
let lastRowKey = "";

const summary = computed(() => chat.conversationOf(props.conversationId) ?? null);
const messages = computed<MessageView[]>(() => chat.messages[props.conversationId] ?? []);
const pending = computed(() => chat.pendingFor(props.conversationId));
const divider = computed(() => chat.dividers[props.conversationId] ?? null);
const hasOlder = computed(() => chat.hasMore[props.conversationId] === true);

const rows = computed<Row[]>(() => {
  const now = Date.now();
  const result: Row[] = [];
  const unread = divider.value;
  let previousAuthor: number | null = null;
  let previousAt = 0;
  let previousDay: string | null = null;
  let dividerDrawn = false;

  if (unread !== null && unread.atTop && unread.count > 0) {
    result.push({ kind: "divider", key: "divider", count: unread.count });
    dividerDrawn = true;
  }

  for (const message of messages.value) {
    const day = dayKey(message.createdAt);
    if (day !== previousDay) {
      result.push({ kind: "day", key: `day-${day}`, label: dayLabel(message.createdAt, now) });
      previousDay = day;
      previousAuthor = null;
    }
    if (unread !== null && !dividerDrawn && unread.messageId === message.id) {
      result.push({ kind: "divider", key: "divider", count: unread.count });
      dividerDrawn = true;
    }
    const grouped =
      previousAuthor === message.authorId &&
      message.createdAt - previousAt <= 5 * 60_000 &&
      !message.deletedAt;
    result.push({
      kind: "message",
      key: `message-${message.id}`,
      message,
      grouped,
      showName: (summary.value?.kind ?? "group") !== "dm",
    });
    previousAuthor = message.authorId;
    previousAt = message.createdAt;
  }

  for (const entry of pending.value) {
    const day = dayKey(entry.createdAt);
    if (day !== previousDay) {
      result.push({ kind: "day", key: `day-${day}`, label: dayLabel(entry.createdAt, now) });
      previousDay = day;
    }
    result.push({ kind: "pending", key: `pending-${entry.localId}`, pending: entry });
  }

  return result;
});

const showPill = computed(() => newPillCount.value > 0 || !chat.atBottom.value);
let initialisedConversation: number | null = null;
let initialScrolling = false;
const pillLabel = computed(() => {
  const count = newPillCount.value;
  if (count > 0) return `${count} new ${count === 1 ? "message" : "messages"}`;
  return "Jump to latest";
});

watch(
  () => rows.value.at(-1)?.key ?? "",
  async (key) => {
    const grew = key !== "" && key !== lastRowKey;
    lastRowKey = key;
    if (!grew) return;
    if (initialScrolling || initialisedConversation !== props.conversationId) return;
    if (chat.atBottom.value) {
      await nextTick();
      scrollToBottom();
    } else {
      newPillCount.value = countNewArrivals();
    }
  },
);

function countNewArrivals(): number {
  if (chat.newSince[props.conversationId] !== undefined) return chat.newSince[props.conversationId];
  return 0;
}

watch(
  () => chat.newSince[props.conversationId],
  (value) => {
    if ((value ?? 0) > 0) newPillCount.value = value;
  },
);

watch(
  () => chat.bottomRequest.value,
  async () => {
    await nextTick();
    scrollToBottom();
  },
);

function findScroller(element: HTMLElement | null): HTMLElement | null {
  let node = element?.parentElement ?? null;
  while (node !== null) {
    const style = window.getComputedStyle(node);
    if (/(auto|scroll)/.test(style.overflowY)) return node;
    node = node.parentElement;
  }
  return null;
}

function scrollToBottom(smooth = false): void {
  const element = scroller.value;
  if (element === null) return;
  element.scrollTo({ top: element.scrollHeight, behavior: smooth ? "smooth" : "auto" });
  newPillCount.value = 0;
  chat.setAtBottom(true);
}

function updateAtBottom(): void {
  const element = scroller.value;
  if (element === null) return;
  const distance = element.scrollHeight - element.scrollTop - element.clientHeight;
  const bottom = distance < 64;
  if (bottom) {
    newPillCount.value = 0;
  }
  chat.setAtBottom(bottom);
  updateDividerInView();
}

function updateDividerInView(): void {
  const element = scroller.value;
  const target = document.getElementById(`divider-${props.conversationId}`);
  if (element === null || target === null) {
    dividerInView.value = true;
    return;
  }
  const elementBox = element.getBoundingClientRect();
  const targetBox = target.getBoundingClientRect();
  dividerInView.value = targetBox.top >= elementBox.top - 8 && targetBox.top <= elementBox.bottom;
}

async function loadOlder(): Promise<void> {
  if (loadingMore.value || !hasOlder.value) return;
  const element = scroller.value;
  if (element === null) return;
  const anchor = element.scrollHeight - element.scrollTop;
  loadingMore.value = true;
  ariaLive.value = "off";
  try {
    const added = await chat.loadOlder(props.conversationId);
    await nextTick();
    if (added) element.scrollTop = element.scrollHeight - anchor;
  } finally {
    loadingMore.value = false;
    // Next frame, so the live region is back on after the prepend settled.
    window.requestAnimationFrame(() => {
      ariaLive.value = "polite";
    });
  }
}

function onScroll(): void {
  updateAtBottom();
  const element = scroller.value;
  if (element !== null && element.scrollTop < 120 && hasOlder.value && !loadingMore.value) {
    void loadOlder();
  }
}

async function scrollToDivider(): Promise<void> {
  const target = document.getElementById(`divider-${props.conversationId}`);
  if (target === null) return;
  target.scrollIntoView({ block: "center", behavior: "auto" });
}

function onOpenImage(items: ViewerItem[], index: number): void {
  emit("open-image", items, index);
}

function onProfile(userId: number): void {
  emit("profile", userId);
}

function onOpenPicker(messageId: number): void {
  emit("open-picker", messageId);
}

function jumpToUnread(): void {
  void scrollToDivider();
  const id = divider.value?.messageId ?? messages.value[0]?.id;
  if (id !== undefined) void chat.focusMessage(props.conversationId, id);
}

function focusMessageInView(messageId: number): void {
  const element = document.getElementById(`message-${messageId}`);
  if (element === null) return;
  element.scrollIntoView({ block: "center", behavior: "auto" });
  element.focus({ preventScroll: true });
  chat.highlightId.value = messageId;
  clearTimeout(highlightTimer);
  highlightTimer = window.setTimeout(() => {
    chat.highlightId.value = null;
  }, 2_600);
}

watch(
  () => chat.focusRequest.value,
  async (request) => {
    if (request === null || request.conversationId !== props.conversationId) return;
    await nextTick();
    focusMessageInView(request.messageId);
  },
);

async function runInitialScroll(): Promise<void> {
  if (initialScrolling || initialisedConversation === props.conversationId) return;
  if (messages.value.length === 0) return;
  initialScrolling = true;
  await nextTick();
  if ((divider.value?.count ?? 0) > 0 && divider.value?.messageId !== null) {
    await scrollToDivider();
    chat.setAtBottom(false);
  } else {
    scrollToBottom();
  }
  updateDividerInView();
  initialisedConversation = props.conversationId;
  initialScrolling = false;
}

watch(
  () => props.conversationId,
  async () => {
    initialisedConversation = null;
    ariaLive.value = "off";
    await nextTick();
    await runInitialScroll();
    window.requestAnimationFrame(() => {
      ariaLive.value = "polite";
    });
  },
);

// The first page of a conversation decides the opening scroll once: at the
// unread divider when there is one, otherwise at the newest message. Later
// length changes are paging, not a new conversation.
watch(
  () => messages.value.length,
  () => {
    void runInitialScroll();
  },
  { immediate: true },
);

watch(
  () => messages.value.length,
  () => {
    for (const message of messages.value) chat.ensurePerson(message.authorId);
  },
  { immediate: true },
);

onMounted(() => {
  scroller.value = findScroller(listEl.value);
  scroller.value?.addEventListener("scroll", onScroll, { passive: true });
  lastRowKey = rows.value.at(-1)?.key ?? "";
  updateAtBottom();
});

onBeforeUnmount(() => {
  scroller.value?.removeEventListener("scroll", onScroll);
  clearTimeout(highlightTimer);
});
</script>

<template>
  <div class="messages-wrap">
    <ol
      ref="listEl"
      class="messages"
      :aria-label="`Messages in ${props.title}`"
      :aria-live="ariaLive"
      aria-relevant="additions"
    >
      <li v-if="hasOlder || loadingMore" class="messages__more">
        <span v-if="loadingMore" class="muted">Loading older messages…</span>
        <button v-else type="button" class="messages__more-button" @click="loadOlder">
          Load older messages
        </button>
      </li>

      <template v-for="row in rows" :key="row.key">
        <li v-if="row.kind === 'day'" class="messages__day" role="separator">
          <span>{{ row.label }}</span>
        </li>
        <li v-else-if="row.kind === 'divider'" :id="`divider-${conversationId}`" class="messages__divider">
          <span>New messages</span>
          <span class="visually-hidden">, {{ row.count }} unread</span>
        </li>
        <MessageItem
          v-else-if="row.kind === 'message'"
          :message="row.message"
          :author="chat.personOf(row.message.authorId)"
          :me-id="meId"
          :am-admin="amAdmin"
          :grouped="row.grouped"
          :show-name="row.showName"
          :class="{ 'message-row--highlight': chat.highlightId.value === row.message.id }"
          @open-image="onOpenImage"
          @profile="onProfile"
          @open-picker="onOpenPicker"
        />
        <PendingMessage
          v-else
          :pending="row.pending"
          :author="chat.personOf(meId)"
        />
      </template>

      <li v-if="messages.length === 0 && pending.length === 0" class="messages__empty">
        <p class="muted">No messages yet. Say hello.</p>
      </li>
    </ol>

    <div class="messages__footer">
      <button
        v-if="showPill"
        type="button"
        class="messages__pill"
        :aria-label="
          newPillCount > 0 ? `${newPillCount} new messages. Jump to latest.` : 'Jump to latest messages'
        "
        @click="scrollToBottom(true)"
      >
        {{ pillLabel }}
        <span aria-hidden="true">↓</span>
      </button>
      <button
        v-if="divider !== null && divider.count > 0 && !dividerInView"
        type="button"
        class="messages__pill messages__pill--divider"
        @click="jumpToUnread"
      >
        Jump to unread ({{ divider.count }})
      </button>
    </div>
  </div>
</template>

<style scoped>
.messages-wrap {
  position: relative;
  display: flex;
  flex-direction: column;
  min-height: 0;
}

.messages {
  display: flex;
  flex-direction: column;
  gap: 1px;
  margin: 0;
  padding: 10px 0 8px;
  list-style: none;
}

.messages__more {
  display: flex;
  justify-content: center;
  padding: 8px;
}

.messages__more-button {
  padding: 4px 12px;
  border: 1px solid var(--line);
  border-radius: var(--radius-pill);
  background: var(--surface-1);
  color: var(--text-2);
  font: inherit;
  font-size: var(--fs-12);
  cursor: pointer;
}

.messages__more-button:hover {
  background: var(--surface-2);
  color: var(--text);
}

.messages__day {
  display: flex;
  justify-content: center;
  padding: 12px 8px 4px;
  font-size: var(--fs-12);
  color: var(--text-2);
}

.messages__day span {
  padding: 2px 10px;
  border: 1px solid var(--line);
  border-radius: var(--radius-pill);
  background: var(--surface-1);
}

.messages__divider {
  display: flex;
  justify-content: center;
  margin: 6px 8px;
  border-top: 1px solid var(--accent);
  font-size: var(--fs-12);
  color: var(--text-2);
}

.messages__divider span:first-child {
  align-self: center;
  margin-top: -0.8em;
  padding: 0 10px;
  background: var(--bg);
}

.messages__empty {
  padding: 32px 16px;
  text-align: center;
  font-size: var(--fs-14);
}

.messages__footer {
  position: sticky;
  bottom: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
  align-items: center;
  padding: 0 0 8px;
  pointer-events: none;
}

.messages__pill {
  padding: 6px 14px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-pill);
  background: var(--surface-1);
  color: var(--text);
  font: inherit;
  font-size: var(--fs-12);
  font-weight: var(--fw-600);
  box-shadow: var(--shadow-modal);
  cursor: pointer;
  pointer-events: auto;
}

.messages__pill:hover {
  background: var(--surface-2);
}

.messages__pill--divider {
  background: var(--accent);
  color: var(--accent-ink);
  border-color: var(--accent);
}

:deep(.message-row--highlight) {
  animation: message-flash 2.4s ease-out;
}

@keyframes message-flash {
  0%,
  60% {
    background: var(--surface-2);
  }
  100% {
    background: transparent;
  }
}

@media (prefers-reduced-motion: reduce) {
  :deep(.message-row--highlight) {
    animation: none;
    background: var(--surface-2);
  }
}
</style>
