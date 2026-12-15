<script setup lang="ts">
/**
 * The nav pane's conversation list (`FR-13`, `FR-30`, `FR-31`).
 *
 * Sorted by last activity as the server returned it; DMs carry their peer's
 * live presence; channels not yet opened are listed separately (a channel is
 * readable by everyone, so it is a directory, not a membership). Archived
 * channels hide behind a device-local switch.
 */
import { computed, ref } from "vue";
import AgentBadge from "../ui/AgentBadge.vue";
import Avatar from "../ui/Avatar.vue";
import { useSession } from "../session";
import { announce } from "../ui/status";
import type { ConversationSummary } from "./types";
import { useChat } from "./store";
import { conversationAvatar, conversationTitle, previewText, shortDate } from "./present";
import { relativeTime } from "../ui/format";
import Icon from "./Icon.vue";

const props = defineProps<{ currentId: number | null }>();
const emit = defineEmits<{ open: [id: number]; newGroup: [] }>();

const chat = useChat();
const { me } = useSession();
const { conversations, channels, listsLoading, listsError, meId, presenceOf } = chat;

const ARCHIVED_KEY = "browntown.show-archived";
const showArchived = ref(readArchived());
const selfConversation = computed(
  () => conversations.value.find((entry) => entry.kind === "self") ?? null,
);
const archivedCount = computed(
  () =>
    conversations.value.filter((entry) => entry.kind !== "self" && entry.isArchived).length +
    channels.value.filter((entry) => !entry.joined && entry.isArchived).length,
);

function readArchived(): boolean {
  try {
    return localStorage.getItem(ARCHIVED_KEY) === "1";
  } catch {
    return false;
  }
}

function toggleArchived(): void {
  showArchived.value = !showArchived.value;
  try {
    localStorage.setItem(ARCHIVED_KEY, showArchived.value ? "1" : "0");
  } catch {
    // The switch still works for this page view.
  }
}

const activeRows = computed(() =>
  conversations.value.filter(
    (entry) => entry.kind !== "self" && (showArchived.value || !entry.isArchived),
  ),
);

const directoryRows = computed(() =>
  channels.value.filter((entry) => !entry.joined && (showArchived.value || !entry.isArchived)),
);

function open(summary: ConversationSummary): void {
  emit("open", summary.id);
  if (summary.isArchived) announce(`${conversationTitle(summary, meId())} is read-only.`);
}

function rowIsAgent(summary: ConversationSummary): boolean {
  return summary.peer !== null && chat.personOf(summary.peer.id)?.kind === "agent";
}

function rowPresence(summary: ConversationSummary): "online" | "away" | "offline" | null {
  if (summary.kind !== "dm" || summary.peer === null || rowIsAgent(summary)) return null;
  return presenceOf(summary.peer.id, summary.peer.presence);
}

function rowTime(summary: ConversationSummary): string {
  const now = Date.now();
  if (summary.lastActivityAt > now - 86_400_000) return relativeTime(summary.lastActivityAt, now);
  return shortDate(summary.lastActivityAt, now);
}

function previewLine(summary: ConversationSummary): string {
  const text = previewText(summary.lastMessage);
  if (text === "") return "No messages yet";
  if (summary.kind === "self") return text;
  if (summary.lastMessage !== null && summary.lastMessage.authorId === meId()) return `You: ${text}`;
  return text;
}

function unreadLabel(summary: ConversationSummary): string {
  if (summary.unreadCount === 0) return "";
  const base = `${summary.unreadCount} unread ${summary.unreadCount === 1 ? "message" : "messages"}`;
  return summary.unreadMentions > 0 ? `${base}, ${summary.unreadMentions} mentioning you` : base;
}
</script>

<template>
  <section class="convs" aria-labelledby="conversations-heading">
    <div class="convs__head">
      <h2 id="conversations-heading" class="convs__heading">Conversations</h2>
      <button type="button" class="convs__new" aria-label="New group" title="New group" @click="emit('newGroup')">
        <Icon name="plus" :size="18" />
      </button>
    </div>

    <p v-if="listsLoading && conversations.length === 0" class="convs__status muted" role="status">
      Loading conversations…
    </p>
    <p v-else-if="listsError" class="convs__status convs__status--error" role="alert">
      {{ listsError }}
      <button type="button" class="button button--quiet" @click="chat.loadLists()">Retry</button>
    </p>

    <ul v-if="selfConversation" class="convs__list convs__pinned">
      <li>
        <button
          type="button"
          class="convs__row convs__row--self"
          :class="{ 'convs__row--active': selfConversation.id === props.currentId }"
          :aria-current="selfConversation.id === props.currentId ? 'true' : undefined"
          @click="open(selfConversation)"
        >
          <Avatar
            :url="me?.user.avatarUrl ?? null"
            :name="me?.user.displayName ?? 'You'"
            :size="40"
          />
          <span class="convs__text">
            <span class="convs__line">
              <span class="convs__name">Notes to self</span>
              <span class="convs__time">{{ rowTime(selfConversation) }}</span>
            </span>
            <span class="convs__line">
              <span class="convs__preview">{{ previewLine(selfConversation) }}</span>
            </span>
          </span>
          <span class="visually-hidden">Pinned</span>
        </button>
      </li>
    </ul>

    <ul v-if="activeRows.length > 0" class="convs__list">
      <li v-for="summary in activeRows" :key="summary.id">
        <button
          type="button"
          class="convs__row"
          :class="{ 'convs__row--active': summary.id === props.currentId }"
          :aria-current="summary.id === props.currentId ? 'true' : undefined"
          @click="open(summary)"
        >
          <Avatar
            :url="conversationAvatar(summary)"
            :name="conversationTitle(summary, meId())"
            :size="40"
            :presence="rowPresence(summary)"
          />
          <span class="convs__text">
            <span class="convs__line">
              <span class="convs__name">{{ conversationTitle(summary, meId()) }}</span>
              <AgentBadge v-if="rowIsAgent(summary)" />
              <span class="convs__time">{{ rowTime(summary) }}</span>
            </span>
            <span class="convs__line">
              <span class="convs__preview" :class="{ 'convs__preview--unread': summary.unreadCount > 0 }">
                {{ previewLine(summary) }}
              </span>
              <span v-if="summary.unreadCount > 0" class="convs__badges">
                <span v-if="summary.unreadMentions > 0" class="convs__badge convs__badge--mention" title="Mentions you">@</span>
                <span class="convs__badge">
                  <span aria-hidden="true">{{ summary.unreadCount > 99 ? "99+" : summary.unreadCount }}</span>
                  <span class="visually-hidden">{{ unreadLabel(summary) }}</span>
                </span>
              </span>
            </span>
          </span>
          <span v-if="summary.isArchived" class="visually-hidden">Archived</span>
        </button>
      </li>
    </ul>
    <p v-else-if="!listsLoading && !listsError && !selfConversation" class="convs__empty muted">
      No conversations yet. Open a person below, or start a group.
    </p>

    <template v-if="directoryRows.length > 0">
      <h3 class="convs__subheading">Channels</h3>
      <ul class="convs__list">
        <li v-for="summary in directoryRows" :key="`channel-${summary.id}`">
          <button type="button" class="convs__row" @click="open(summary)">
            <Avatar
              :url="conversationAvatar(summary)"
              :name="conversationTitle(summary, meId())"
              :size="40"
            />
            <span class="convs__text">
              <span class="convs__line">
                <span class="convs__name">{{ conversationTitle(summary, meId()) }}</span>
              <AgentBadge v-if="rowIsAgent(summary)" />
                <span class="convs__hint">Open</span>
              </span>
              <span class="convs__line">
                <span class="convs__preview muted">Channel · readable by everyone</span>
              </span>
            </span>
          </button>
        </li>
      </ul>
    </template>

    <label v-if="archivedCount > 0" class="convs__archived">
      <input type="checkbox" :checked="showArchived" @change="toggleArchived" />
      <span>Show archived ({{ archivedCount }})</span>
    </label>
  </section>
</template>

<style scoped>
.convs {
  padding: 12px 12px 6px;
}

.convs__head {
  display: flex;
  gap: 8px;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
}

.convs__heading,
.convs__subheading {
  font-size: var(--fs-13);
  font-weight: var(--fw-600);
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--text-2);
}

.convs__subheading {
  margin: 16px 4px 8px;
}

.convs__new {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border: 1px solid var(--line);
  border-radius: var(--radius-pill);
  background: transparent;
  color: var(--text-2);
  cursor: pointer;
}

.convs__new:hover {
  background: var(--surface-2);
  color: var(--text);
}

.convs__status {
  margin: 4px 4px 12px;
  font-size: var(--fs-13);
}

.convs__status--error {
  color: var(--text);
}

.convs__list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.convs__pinned {
  margin-bottom: 6px;
  padding-bottom: 6px;
  border-bottom: 1px solid var(--line);
}

.convs__row {
  display: flex;
  gap: 10px;
  align-items: center;
  width: 100%;
  padding: 8px;
  border: 0;
  border-radius: var(--radius-md);
  background: transparent;
  color: var(--text);
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.convs__row:hover {
  background: var(--surface-2);
}

.convs__row--active {
  background: var(--surface-2);
  box-shadow: inset 3px 0 0 var(--accent);
}

.convs__text {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.convs__line {
  display: flex;
  gap: 8px;
  align-items: baseline;
  justify-content: space-between;
  min-width: 0;
}

.convs__name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--fs-14);
  font-weight: var(--fw-600);
}

.convs__time,
.convs__hint {
  flex: none;
  font-size: var(--fs-12);
  color: var(--text-2);
}

.convs__hint {
  font-weight: var(--fw-600);
}

.convs__preview {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--fs-13);
  color: var(--text-2);
}

.convs__preview--unread {
  color: var(--text);
  font-weight: var(--fw-600);
}

.convs__badges {
  display: inline-flex;
  flex: none;
  gap: 4px;
  align-items: center;
}

.convs__badge {
  min-width: 20px;
  padding: 1px 6px;
  border-radius: var(--radius-pill);
  background: var(--accent);
  color: var(--accent-ink);
  font-size: var(--fs-12);
  font-weight: var(--fw-600);
  text-align: center;
}

.convs__badge--mention {
  background: var(--warn);
  color: var(--text);
}

.convs__empty {
  margin: 4px 4px 12px;
  font-size: var(--fs-13);
}

.convs__archived {
  display: flex;
  gap: 8px;
  align-items: center;
  margin: 12px 4px 0;
  font-size: var(--fs-13);
  color: var(--text-2);
  cursor: pointer;
}
</style>
