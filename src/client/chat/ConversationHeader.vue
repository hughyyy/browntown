<script setup lang="ts">
/**
 * The conversation header (`FR-13`, `FR-29`, `FR-31`): who you are talking to,
 * their live presence for a DM, the channel's post policy as a badge, and the
 * members button that opens the details column.
 */
import { computed, onBeforeUnmount, ref, watch } from "vue";
import type { Presence } from "../../shared/types";
import { useShell } from "../layout/shell";
import AgentBadge from "../ui/AgentBadge.vue";
import Avatar from "../ui/Avatar.vue";
import { absoluteTime, relativeTime } from "../ui/format";
import Icon from "./Icon.vue";
import { conversationAvatar, conversationTitle } from "./present";
import {
  PIN_COST,
  ensurePins,
  ensureSurface,
  pinsByConversation,
  pinsError,
  pinsLoading,
  surfaces,
} from "./governance";
import { useChat } from "./store";
import type { ConversationSummary } from "./types";

const props = defineProps<{ summary: ConversationSummary }>();

const emit = defineEmits<{ search: [] }>();

const chat = useChat();
const shell = useShell();
const asideOpen = computed(() => shell?.asideOpen.value ?? true);

const title = computed(() => conversationTitle(props.summary, chat.meId()));

const peerIsAgent = computed(
  () =>
    props.summary.kind === "dm" &&
    props.summary.peer !== null &&
    chat.personOf(props.summary.peer.id)?.kind === "agent",
);

const peerPresence = computed<Presence | null>(() => {
  if (props.summary.kind !== "dm" || props.summary.peer === null || peerIsAgent.value) {
    return null;
  }
  return chat.presenceOf(props.summary.peer.id, props.summary.peer.presence);
});

const PRESENCE_TEXT: Record<Presence, string> = {
  online: "Online",
  away: "Away",
  offline: "Offline",
};

const memberCount = computed(() => props.summary.members.length);
const memberWord = computed(() => (memberCount.value === 1 ? "member" : "members"));

// --- channel surface -------------------------------------------------------

const isChannel = computed(() => props.summary.kind === "channel");
const surface = computed(() => (isChannel.value ? surfaces[props.summary.id] : undefined));
const topic = computed(() => surface.value?.topic?.trim() ?? "");

// --- pins ------------------------------------------------------------------

const pinsOpen = ref(false);
const pins = computed(() => pinsByConversation[props.summary.id] ?? []);
const pinsBusy = computed(() => pinsLoading[props.summary.id] === true);
const pinsLoadError = computed(() => pinsError[props.summary.id] ?? null);

watch(
  () => [props.summary.id, props.summary.kind] as const,
  ([id, kind]) => {
    closePins();
    void ensurePins(id);
    if (kind === "channel") void ensureSurface(id);
  },
  { immediate: true },
);

watch(
  pins,
  (list) => {
    for (const pin of list) chat.ensurePerson(pin.pinnedBy);
  },
  { immediate: true },
);

function closeListeners(): void {
  document.removeEventListener("pointerdown", onOutsidePointer, true);
  document.removeEventListener("keydown", onEscape);
}

function closePins(): void {
  if (!pinsOpen.value) return;
  pinsOpen.value = false;
  closeListeners();
}

function onOutsidePointer(event: PointerEvent): void {
  const target = event.target;
  if (target instanceof Element && target.closest(".thread-head__pins-wrap")) return;
  closePins();
}

function onEscape(event: KeyboardEvent): void {
  if (event.key === "Escape") closePins();
}

function togglePins(): void {
  if (pinsOpen.value) {
    closePins();
    return;
  }
  pinsOpen.value = true;
  void ensurePins(props.summary.id, true);
  document.addEventListener("pointerdown", onOutsidePointer, true);
  document.addEventListener("keydown", onEscape);
}

function pinnerName(userId: number): string {
  return chat.personOf(userId)?.displayName ?? `User ${userId}`;
}

function jumpToPin(messageId: number): void {
  closePins();
  void chat.focusMessage(props.summary.id, messageId);
}

onBeforeUnmount(closeListeners);
</script>

<template>
  <header class="thread-head">
    <Avatar
      :url="conversationAvatar(summary)"
      :name="title"
      :size="40"
      :presence="peerPresence"
    />

    <div class="thread-head__text">
      <h2 id="thread-title" class="thread-head__name">
        {{ title }}
        <AgentBadge v-if="peerIsAgent" />
      </h2>
      <p class="thread-head__meta">
        <template v-if="peerIsAgent">Agent</template>
        <template v-else-if="peerPresence !== null">{{ PRESENCE_TEXT[peerPresence] }}</template>
        <template v-else>{{ memberCount }} {{ memberWord }}</template>
        <span v-if="summary.kind === 'channel'" class="thread-head__dot" aria-hidden="true">·</span>
        <span v-if="summary.kind === 'channel'" class="thread-head__policy">{{
          summary.postPolicy === "admins" ? "Only admins can post" : "Anyone can post"
        }}</span>
        <span v-if="summary.isArchived" class="thread-head__badge">Archived · read-only</span>
      </p>
      <p v-if="topic !== ''" class="thread-head__topic" :title="topic">{{ topic }}</p>
    </div>

    <div class="thread-head__actions">
      <div class="thread-head__pins-wrap">
        <button
          type="button"
          class="thread-head__button"
          :aria-label="`Pinned messages (${pins.length})`"
          :aria-expanded="pinsOpen"
          aria-controls="pins-panel"
          title="Pinned messages"
          @click="togglePins"
        >
          <Icon name="pin" :size="18" />
          <span v-if="pins.length > 0" class="thread-head__count">{{ pins.length }}</span>
        </button>

        <div
          v-if="pinsOpen"
          id="pins-panel"
          class="pins-panel"
          role="region"
          aria-label="Pinned messages"
        >
          <header class="pins-panel__head">
            <h3 class="pins-panel__title">Pinned messages</h3>
            <button
              type="button"
              class="pins-panel__close"
              aria-label="Close pinned messages"
              @click="closePins"
            >
              ×
            </button>
          </header>

          <p v-if="pinsBusy && pins.length === 0" class="pins-panel__status muted" role="status">
            Loading…
          </p>
          <p v-else-if="pinsLoadError" class="pins-panel__error" role="alert">
            {{ pinsLoadError }}
            <button
              type="button"
              class="button button--quiet pins-panel__retry"
              @click="ensurePins(summary.id, true)"
            >
              Retry
            </button>
          </p>
          <p v-else-if="pins.length === 0" class="pins-panel__empty muted">
            No pinned messages. Pin one for {{ PIN_COST }} tokens.
          </p>
          <ul v-else class="pins-panel__list">
            <li v-for="pin in pins" :key="pin.messageId">
              <button
                type="button"
                class="pins-panel__item"
                @click="jumpToPin(pin.messageId)"
              >
                <span class="pins-panel__preview">{{ pin.preview || "Message" }}</span>
                <span class="pins-panel__meta">
                  Pinned by {{ pinnerName(pin.pinnedBy) }} ·
                  <time
                    :datetime="new Date(pin.createdAt).toISOString()"
                    :title="absoluteTime(pin.createdAt)"
                  >
                    {{ relativeTime(pin.createdAt) }}
                  </time>
                </span>
              </button>
            </li>
          </ul>
        </div>
      </div>

      <button type="button" class="thread-head__button" aria-label="Search messages" title="Search (Ctrl/Cmd+K)" @click="emit('search')">
        <Icon name="search" :size="18" />
      </button>
      <button
        id="thread-members-toggle"
        type="button"
        class="thread-head__button"
        :aria-label="asideOpen ? 'Hide member details' : 'Show member details'"
        :aria-expanded="asideOpen"
        aria-controls="thread-aside"
        title="Members"
        @click="shell?.toggleAside()"
      >
        <Icon name="members" :size="18" />
        <span class="thread-head__count">{{ memberCount }}</span>
      </button>
    </div>
  </header>
</template>

<style scoped>
.thread-head {
  position: sticky;
  top: 0;
  /* Above message action toolbars (z-index 4); below the quick-reaction and
     reaction-tooltip popovers (20/25) that must escape toward the top. */
  z-index: 10;
  display: flex;
  gap: 12px;
  align-items: center;
  padding: 10px 16px;
  border-bottom: 1px solid var(--line);
  background: color-mix(in srgb, var(--bg) 92%, transparent);
  backdrop-filter: blur(8px);
}

.thread-head__text {
  flex: 1;
  min-width: 0;
}

.thread-head__name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--fs-16);
  font-weight: var(--fw-600);
}

.thread-head__meta {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
  margin: 0;
  font-size: var(--fs-13);
  color: var(--text-2);
}

.thread-head__dot {
  color: var(--text-3);
}

.thread-head__policy {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.thread-head__badge {
  padding: 1px 8px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-pill);
  font-size: var(--fs-12);
}

.thread-head__topic {
  margin: 2px 0 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--fs-13);
  color: var(--text-2);
}

.thread-head__actions {
  display: flex;
  flex: none;
  gap: 4px;
  align-items: center;
}

.thread-head__pins-wrap {
  position: relative;
  display: inline-flex;
}

.pins-panel {
  position: absolute;
  top: calc(100% + 8px);
  right: 0;
  z-index: 30;
  width: min(320px, calc(100vw - 32px));
  max-height: min(320px, 50vh);
  padding: 8px;
  overflow-y: auto;
  border: 1px solid var(--line);
  border-radius: var(--radius-lg);
  background: var(--surface-1);
  color: var(--text);
  box-shadow: var(--shadow-modal);
}

.pins-panel__head {
  display: flex;
  gap: 8px;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 4px;
}

.pins-panel__title {
  font-size: var(--fs-13);
  font-weight: var(--fw-600);
  color: var(--text-2);
}

.pins-panel__close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border: 0;
  border-radius: var(--radius-pill);
  background: transparent;
  color: var(--text-2);
  font: inherit;
  font-size: 18px;
  line-height: 1;
  cursor: pointer;
}

.pins-panel__close:hover {
  background: var(--surface-2);
  color: var(--text);
}

.pins-panel__status,
.pins-panel__empty,
.pins-panel__error {
  margin: 4px 0;
  font-size: var(--fs-13);
}

.pins-panel__error {
  display: flex;
  gap: 8px;
  align-items: center;
  padding: 6px 8px;
  border: 1px solid var(--err);
  border-radius: var(--radius-sm);
  background: var(--err-soft);
  font-size: var(--fs-12);
}

.pins-panel__retry {
  min-height: 28px;
  padding: 2px 8px;
  font-size: var(--fs-12);
}

.pins-panel__list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.pins-panel__item {
  display: flex;
  flex-direction: column;
  gap: 2px;
  width: 100%;
  padding: 8px;
  border: 0;
  border-radius: var(--radius-md);
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.pins-panel__item:hover {
  background: var(--surface-2);
}

.pins-panel__preview {
  display: -webkit-box;
  overflow: hidden;
  font-size: var(--fs-13);
  overflow-wrap: anywhere;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
}

.pins-panel__meta {
  font-size: var(--fs-11);
  color: var(--text-2);
}

.thread-head__button {
  display: inline-flex;
  gap: 4px;
  align-items: center;
  justify-content: center;
  min-width: 38px;
  min-height: 38px;
  padding: 0 8px;
  border: 1px solid transparent;
  border-radius: var(--radius-pill);
  background: transparent;
  color: var(--text-2);
  font: inherit;
  font-size: var(--fs-13);
  cursor: pointer;
}

.thread-head__button:hover {
  background: var(--surface-2);
  color: var(--text);
}

.thread-head__count {
  font-variant-numeric: tabular-nums;
}

@media (max-width: 899.98px) {
  .thread-head {
    background: var(--bg);
    backdrop-filter: none;
  }
}

@media (prefers-reduced-motion: reduce) {
  .thread-head {
    backdrop-filter: none;
    background: var(--bg);
  }
}
</style>
