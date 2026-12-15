<script setup lang="ts">
/**
 * The conversation header (`FR-13`, `FR-29`, `FR-31`): who you are talking to,
 * their live presence for a DM, the channel's post policy as a badge, and the
 * members button that opens the details column.
 */
import { computed } from "vue";
import type { Presence } from "../../shared/types";
import { useShell } from "../layout/shell";
import AgentBadge from "../ui/AgentBadge.vue";
import Avatar from "../ui/Avatar.vue";
import Icon from "./Icon.vue";
import { conversationAvatar, conversationTitle } from "./present";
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
    </div>

    <div class="thread-head__actions">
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

.thread-head__actions {
  display: flex;
  flex: none;
  gap: 4px;
  align-items: center;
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
