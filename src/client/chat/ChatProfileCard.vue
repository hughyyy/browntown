<script setup lang="ts">
/**
 * Chat profile card with governance extras (`FR-7`, `FR-58`, `FR-61`,
 * `FR-63`): flair beside the name, public token balance, and Send tokens.
 * The directory keeps its own simpler card; opening a profile from the chat
 * surface uses this one.
 */
import { computed, ref, watch } from "vue";
import type { Presence } from "../../shared/types";
import type { DirectoryUser } from "../directory/types";
import { useSession } from "../session";
import AgentBadge from "../ui/AgentBadge.vue";
import Avatar from "../ui/Avatar.vue";
import { relativeTime } from "../ui/format";
import DialogShell from "./DialogShell.vue";
import FlairBadge from "./FlairBadge.vue";
import SendTokensDialog from "./SendTokensDialog.vue";
import { balances, ensureBalance } from "./governance";

const props = defineProps<{ user: DirectoryUser }>();

const emit = defineEmits<{
  close: [];
  message: [user: DirectoryUser];
  addToGroup: [user: DirectoryUser];
}>();

const session = useSession();
const meId = computed(() => session.me.value?.user.id ?? 0);
const agent = computed(() => props.user.kind === "agent");

const PRESENCE_LABELS: Record<Presence, string> = {
  online: "Online",
  away: "Away",
  offline: "Offline",
};

const balance = computed(() => balances[props.user.id]);
const balanceFailed = ref(false);
const sendOpen = ref(false);

const canSend = computed(() => !agent.value && props.user.id !== meId.value);

watch(
  () => props.user.id,
  (id) => {
    balanceFailed.value = false;
    void ensureBalance(id).then((view) => {
      if (view === null && props.user.id === id) balanceFailed.value = true;
    });
    if (meId.value > 0) void ensureBalance(meId.value);
  },
  { immediate: true },
);

const balanceText = computed(() => {
  if (balance.value !== undefined) return String(balance.value.balance);
  return balanceFailed.value ? "Unavailable" : "…";
});
</script>

<template>
  <DialogShell labelledby="profile-card-name" @close="emit('close')">
    <div class="profile-card__body">
      <div class="profile-card__identity">
        <Avatar
          :url="user.avatarUrl"
          :name="user.displayName"
          :size="64"
          :presence="agent ? null : user.presence"
        />
        <div class="profile-card__identity-text">
          <h2 id="profile-card-name" class="profile-card__name">
            {{ user.displayName }}
            <FlairBadge :user-id="user.id" />
            <AgentBadge v-if="agent" />
          </h2>
          <p class="profile-card__handle">@{{ user.handle }}</p>
        </div>
      </div>

      <p v-if="!agent" class="profile-card__presence">
        {{ PRESENCE_LABELS[user.presence] }}
        <span v-if="user.presence === 'offline' && user.lastSeenAt" class="muted">
          · last seen {{ relativeTime(user.lastSeenAt) }}
        </span>
      </p>

      <p v-if="user.statusText" class="profile-card__status">{{ user.statusText }}</p>

      <p class="profile-card__tokens">
        <span class="muted">Tokens</span>
        <strong>{{ balanceText }}</strong>
      </p>

      <div class="profile-card__actions">
        <button type="button" class="button button--primary" @click="emit('message', user)">
          Message
        </button>
        <button type="button" class="button" @click="emit('addToGroup', user)">
          Add to group
        </button>
        <button v-if="canSend" type="button" class="button" @click="sendOpen = true">
          Send tokens
        </button>
        <button type="button" class="button button--quiet" @click="emit('close')">Close</button>
      </div>
    </div>
  </DialogShell>

  <SendTokensDialog
    v-if="sendOpen"
    :to-user="user"
    @close="sendOpen = false"
  />
</template>

<style scoped>
.profile-card__body {
  display: flex;
  flex-direction: column;
  gap: 6px;
  width: min(360px, calc(100vw - 32px));
  padding: 24px;
  color: var(--text);
}

.profile-card__identity {
  display: flex;
  gap: 12px;
  align-items: center;
}

.profile-card__identity-text {
  min-width: 0;
}

.profile-card__name {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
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

.profile-card__tokens {
  display: flex;
  gap: 8px;
  align-items: baseline;
  margin: 8px 0 0;
  padding: 8px 12px;
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--surface-2);
  font-size: var(--fs-14);
}

.profile-card__tokens strong {
  font-variant-numeric: tabular-nums;
}

.profile-card__actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 16px;
}
</style>
