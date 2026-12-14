<script setup lang="ts">
/**
 * The details column (`FR-32`): the conversation's identity, a channel's post
 * policy, and the members with their roles and live presence where it exists.
 * Membership management is out of this dispatch's scope; this is the roster the
 * header's members button opens.
 */
import { computed } from "vue";
import Avatar from "../ui/Avatar.vue";
import { conversationAvatar, conversationTitle } from "./present";
import { useChat } from "./store";
import type { ConversationSummary } from "./types";

const props = defineProps<{ summary: ConversationSummary }>();

const chat = useChat();

const title = computed(() => conversationTitle(props.summary, chat.meId()));
const members = computed(() =>
  [...props.summary.members].sort((a, b) => {
    if (a.role !== b.role) return a.role === "owner" ? -1 : 1;
    return a.displayName.localeCompare(b.displayName);
  }),
);

function presenceFor(userId: number): "online" | "away" | "offline" | null {
  if (props.summary.kind === "channel") return null;
  if (props.summary.kind === "dm" && props.summary.peer?.id === userId) {
    return chat.presenceOf(userId, props.summary.peer.presence);
  }
  return chat.presenceOf(userId, "offline");
}

const kindLabel = computed(() => {
  if (props.summary.kind === "dm") return "Direct message";
  return props.summary.kind === "channel" ? "Channel" : "Group";
});
</script>

<template>
  <div class="details">
    <div class="details__identity">
      <Avatar :url="conversationAvatar(summary)" :name="title" :size="56" />
      <div class="details__identity-text">
        <h2 class="details__name">{{ title }}</h2>
        <p class="details__kind">{{ kindLabel }}</p>
      </div>
    </div>

    <p v-if="summary.kind === 'channel'" class="details__note">
      Everyone can read a channel.
      {{
        summary.postPolicy === "admins"
          ? "Only admins can post in this one."
          : "Anyone can post in this one."
      }}
      <template v-if="summary.isArchived"> It is archived, so it is read-only for everyone but admins.</template>
    </p>

    <h3 class="details__heading">
      Members <span class="details__count">{{ members.length }}</span>
    </h3>

    <ul v-if="members.length > 0" class="details__members">
      <li v-for="member in members" :key="member.id" class="details__member">
        <Avatar
          :url="member.avatarUrl"
          :name="member.displayName"
          :size="32"
          :presence="presenceFor(member.id)"
        />
        <span class="details__member-text">
          <span class="details__member-name">
            {{ member.displayName }}
            <span v-if="member.id === chat.meId()" class="details__you">(you)</span>
          </span>
          <span class="details__member-handle">@{{ member.handle }}</span>
        </span>
        <span v-if="member.role === 'owner'" class="details__role">Owner</span>
      </li>
    </ul>
    <p v-else class="details__empty muted">Only you are here so far.</p>
  </div>
</template>

<style scoped>
.details {
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 16px;
}

.details__identity {
  display: flex;
  gap: 12px;
  align-items: center;
}

.details__identity-text {
  min-width: 0;
}

.details__name {
  overflow-wrap: anywhere;
  font-size: var(--fs-16);
}

.details__kind {
  margin: 2px 0 0;
  font-size: var(--fs-13);
  color: var(--text-2);
}

.details__note {
  margin: 0;
  padding: 10px 12px;
  border: 1px dashed var(--line-strong);
  border-radius: var(--radius-md);
  font-size: var(--fs-13);
  color: var(--text-2);
}

.details__heading {
  margin: 0;
  font-size: var(--fs-13);
  font-weight: var(--fw-600);
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--text-2);
}

.details__count {
  font-variant-numeric: tabular-nums;
}

.details__members {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.details__member {
  display: flex;
  gap: 10px;
  align-items: center;
  padding: 4px 0;
}

.details__member-text {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
}

.details__member-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--fs-14);
}

.details__you {
  color: var(--text-2);
  font-size: var(--fs-12);
}

.details__member-handle {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--fs-12);
  color: var(--text-2);
}

.details__role {
  flex: none;
  padding: 1px 8px;
  border: 1px solid var(--line);
  border-radius: var(--radius-pill);
  font-size: var(--fs-12);
  color: var(--text-2);
}

.details__empty {
  margin: 0;
  font-size: var(--fs-13);
}
</style>
