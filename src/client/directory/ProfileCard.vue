<script setup lang="ts">
/**
 * A person's profile card (`FR-7`): avatar, display name, handle, status
 * message, presence, and the two actions. Rendered in a native `<dialog>` so
 * Escape, focus trapping and the backdrop come from the platform.
 *
 * "Message" and "Add to group" are events: CHAT-UI owns the conversation
 * surface and replaces the handlers ChatPage passes today.
 */
import { computed, onMounted, ref } from "vue";
import type { Presence } from "../../shared/types";
import AgentBadge from "../ui/AgentBadge.vue";
import Avatar from "../ui/Avatar.vue";
import { relativeTime } from "../ui/format";
import type { DirectoryUser } from "./types";

const props = defineProps<{ user: DirectoryUser }>();

const emit = defineEmits<{
  close: [];
  message: [user: DirectoryUser];
  addToGroup: [user: DirectoryUser];
}>();

const agent = computed(() => props.user.kind === "agent");

const dialog = ref<HTMLDialogElement | null>(null);

const PRESENCE_LABELS: Record<Presence, string> = {
  online: "Online",
  away: "Away",
  offline: "Offline",
};

onMounted(() => dialog.value?.showModal());

function close(): void {
  dialog.value?.close();
}

/** A click on the dialog element itself (not its content) is a backdrop click. */
function onBackdrop(event: MouseEvent): void {
  if (event.target === dialog.value) close();
}
</script>

<template>
  <dialog
    ref="dialog"
    class="profile-card"
    aria-labelledby="profile-card-name"
    @close="emit('close')"
    @click="onBackdrop"
  >
    <div class="profile-card__body">
      <Avatar
        :url="user.avatarUrl"
        :name="user.displayName"
        :size="64"
        :presence="agent ? null : user.presence"
      />

      <h2 id="profile-card-name" class="profile-card__name">
        {{ user.displayName }}
        <AgentBadge v-if="agent" />
      </h2>
      <p class="profile-card__handle">@{{ user.handle }}</p>

      <p v-if="!agent" class="profile-card__presence">
        {{ PRESENCE_LABELS[user.presence] }}
        <span v-if="user.presence === 'offline' && user.lastSeenAt" class="muted">
          · last seen {{ relativeTime(user.lastSeenAt) }}
        </span>
      </p>

      <p v-if="user.statusText" class="profile-card__status">{{ user.statusText }}</p>

      <div class="profile-card__actions">
        <button type="button" class="button button--primary" @click="emit('message', user)">
          Message
        </button>
        <button type="button" class="button" @click="emit('addToGroup', user)">
          Add to group
        </button>
        <button type="button" class="button button--quiet" @click="close">Close</button>
      </div>
    </div>
  </dialog>
</template>

<style scoped>
.profile-card {
  width: min(360px, calc(100vw - 32px));
  padding: 0;
  border: 1px solid var(--line);
  border-radius: var(--radius-xl);
  background: var(--surface-1);
  color: var(--text);
  box-shadow: var(--shadow-modal);
}

.profile-card::backdrop {
  background: var(--overlay);
}

.profile-card__body {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 24px;
}

.profile-card__name {
  display: flex;
  gap: 8px;
  align-items: center;
  margin-top: 8px;
  font-size: var(--fs-20);
}

.profile-card__handle {
  margin: 0;
  color: var(--text-2);
}

.profile-card__presence {
  margin: 0;
  font-size: var(--fs-14);
  color: var(--text-2);
}

.profile-card__status {
  margin: 8px 0 0;
  padding: 8px 12px;
  border-radius: var(--radius-md);
  background: var(--surface-2);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.profile-card__actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 16px;
}
</style>
