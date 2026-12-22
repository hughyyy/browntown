<script setup lang="ts">
/**
 * The details column (`FR-32`, `FR-12`, `D-53`, `D-54`): the conversation's
 * identity, a channel's post policy, and the group roster. Any member can add
 * people; only the group owner can remove someone else. The reader's own row
 * offers Leave group instead of a remove control. There is no promotion UI —
 * rights belong to the creator.
 */
import { computed, ref } from "vue";
import { useRouter } from "vue-router";
import { useShell } from "../layout/shell";
import { ApiError } from "../api";
import AgentBadge from "../ui/AgentBadge.vue";
import Avatar from "../ui/Avatar.vue";
import { announce } from "../ui/status";
import AddMembersDialog from "./AddMembersDialog.vue";
import DialogShell from "./DialogShell.vue";
import FlairBadge from "./FlairBadge.vue";
import { conversationAvatar, conversationTitle } from "./present";
import { useChat } from "./store";
import type { ConversationMember, ConversationSummary } from "./types";

const props = defineProps<{ summary: ConversationSummary }>();

const chat = useChat();
const shell = useShell();
const router = useRouter();

const title = computed(() => conversationTitle(props.summary, chat.meId()));
const members = computed(() =>
  [...props.summary.members].sort((a, b) => {
    if (a.role !== b.role) return a.role === "owner" ? -1 : 1;
    return a.displayName.localeCompare(b.displayName);
  }),
);

const isGroup = computed(() => props.summary.kind === "group");
const viewerIsMember = computed(() =>
  props.summary.members.some((member) => member.id === chat.meId()),
);
const isOwner = computed(() => props.summary.role === "owner");

/** Every member may add (`FR-12`, `D-53`). */
const canAddMembers = computed(() => isGroup.value && viewerIsMember.value);

/** The group owner only (`D-54`); never the reader's own row. */
const canRemoveMembers = computed(
  () => isGroup.value && viewerIsMember.value && isOwner.value,
);

function canRemove(member: ConversationMember): boolean {
  return canRemoveMembers.value && member.id !== chat.meId();
}

function presenceFor(userId: number): "online" | "away" | "offline" | null {
  // Agents have no presence; channels keep no per-member presence.
  if (chat.personOf(userId)?.kind === "agent") return null;
  if (props.summary.kind === "channel" || props.summary.kind === "self") return null;
  if (props.summary.kind === "dm" && props.summary.peer?.id === userId) {
    return chat.presenceOf(userId, props.summary.peer.presence);
  }
  return chat.presenceOf(userId, "offline");
}

const kindLabel = computed(() => {
  if (props.summary.kind === "self") return "Notes to self";
  if (props.summary.kind === "dm") return "Direct message";
  return props.summary.kind === "channel" ? "Channel" : "Group";
});

const addOpen = ref(false);
const removeTarget = ref<ConversationMember | null>(null);
const removing = ref(false);
const removeError = ref<string | null>(null);
const leaveOpen = ref(false);
const leaving = ref(false);
const leaveError = ref<string | null>(null);

function errorMessage(cause: unknown, fallback: string): string {
  if (cause instanceof ApiError && cause.message !== "") return cause.message;
  if (cause instanceof Error && cause.message !== "") return cause.message;
  return fallback;
}

function closeRemove(): void {
  if (removing.value) return;
  removeTarget.value = null;
  removeError.value = null;
}

async function confirmRemove(): Promise<void> {
  const target = removeTarget.value;
  if (target === null || removing.value) return;
  removing.value = true;
  removeError.value = null;
  try {
    await chat.removeMember(props.summary.id, target.id);
    announce(`${target.displayName} removed from ${title.value}.`);
    removeTarget.value = null;
  } catch (cause) {
    removeError.value = errorMessage(cause, "That person couldn't be removed.");
  } finally {
    removing.value = false;
  }
}

function openLeave(): void {
  leaveError.value = null;
  leaveOpen.value = true;
}

function closeLeave(): void {
  if (leaving.value) return;
  leaveOpen.value = false;
  leaveError.value = null;
}

async function confirmLeave(): Promise<void> {
  if (leaving.value) return;
  leaving.value = true;
  leaveError.value = null;
  try {
    await chat.leaveGroup(props.summary.id);
    leaveOpen.value = false;
    announce(`You left ${title.value}.`);
    if (shell?.narrow.value) shell.show("nav");
    else if (shell?.asideOpen.value) shell.toggleAside();
    void router.replace({ name: "chat" });
  } catch (cause) {
    leaveError.value = errorMessage(cause, "You couldn't leave that group.");
  } finally {
    leaving.value = false;
  }
}

function onAdded(): void {
  addOpen.value = false;
}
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

    <div class="details__members-head">
      <h3 class="details__heading">
        Members <span class="details__count">{{ members.length }}</span>
      </h3>
      <button
        v-if="canAddMembers"
        type="button"
        class="details__add"
        @click="addOpen = true"
      >
        Add members
      </button>
    </div>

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
            <FlairBadge :user-id="member.id" />
            <AgentBadge v-if="chat.personOf(member.id)?.kind === 'agent'" />
            <span v-if="member.id === chat.meId()" class="details__you">(you)</span>
          </span>
          <span class="details__member-handle">@{{ member.handle }}</span>
        </span>
        <span class="details__member-actions">
          <span v-if="member.role === 'owner'" class="details__role">Group owner</span>
          <button
            v-if="isGroup && member.id === chat.meId()"
            type="button"
            class="details__action"
            @click="openLeave"
          >
            Leave group
          </button>
          <button
            v-else-if="canRemove(member)"
            type="button"
            class="details__action details__action--danger"
            :aria-label="`Remove ${member.displayName} from the group`"
            @click="removeTarget = member"
          >
            Remove
          </button>
        </span>
      </li>
    </ul>
    <p v-else class="details__empty muted">Only you are here so far.</p>

    <AddMembersDialog
      v-if="addOpen"
      :conversation-id="summary.id"
      :existing-member-ids="summary.members.map((member) => member.id)"
      @close="addOpen = false"
      @added="onAdded"
    />

    <DialogShell
      v-if="removeTarget !== null"
      labelledby="remove-member-heading"
      :dismissible="!removing"
      @close="closeRemove"
    >
      <div class="member-dialog">
        <h2 id="remove-member-heading" class="member-dialog__title">
          Remove {{ removeTarget.displayName }}?
        </h2>
        <p class="member-dialog__text">
          They lose access to this group's history immediately. You can add them again later.
        </p>
        <p v-if="removeError" class="member-dialog__error" role="alert">{{ removeError }}</p>
        <div class="member-dialog__actions">
          <button type="button" class="button button--quiet" data-autofocus @click="closeRemove">
            Cancel
          </button>
          <button
            type="button"
            class="button button--danger"
            :disabled="removing"
            @click="confirmRemove"
          >
            {{ removing ? "Removing…" : "Remove" }}
          </button>
        </div>
      </div>
    </DialogShell>

    <DialogShell
      v-if="leaveOpen"
      labelledby="leave-group-heading"
      :dismissible="!leaving"
      @close="closeLeave"
    >
      <div class="member-dialog">
        <h2 id="leave-group-heading" class="member-dialog__title">Leave {{ title }}?</h2>
        <p class="member-dialog__text">
          You'll lose access to its history. If you're the last member, the group is deleted.
        </p>
        <p v-if="leaveError" class="member-dialog__error" role="alert">{{ leaveError }}</p>
        <div class="member-dialog__actions">
          <button type="button" class="button button--quiet" data-autofocus @click="closeLeave">
            Cancel
          </button>
          <button
            type="button"
            class="button button--danger"
            :disabled="leaving"
            @click="confirmLeave"
          >
            {{ leaving ? "Leaving…" : "Leave group" }}
          </button>
        </div>
      </div>
    </DialogShell>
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

.details__members-head {
  display: flex;
  gap: 8px;
  align-items: baseline;
  justify-content: space-between;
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

.details__add {
  padding: 2px 10px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-pill);
  background: transparent;
  color: var(--text);
  font: inherit;
  font-size: var(--fs-12);
  font-weight: var(--fw-600);
  cursor: pointer;
}

.details__add:hover {
  background: var(--surface-2);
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

.details__member-actions {
  display: inline-flex;
  flex: none;
  flex-wrap: wrap;
  gap: 4px;
  align-items: center;
  justify-content: flex-end;
}

.details__role {
  padding: 1px 8px;
  border: 1px solid var(--line);
  border-radius: var(--radius-pill);
  font-size: var(--fs-12);
  color: var(--text-2);
}

.details__action {
  padding: 1px 8px;
  border: 1px solid var(--line);
  border-radius: var(--radius-pill);
  background: transparent;
  color: var(--text-2);
  font: inherit;
  font-size: var(--fs-12);
  cursor: pointer;
}

.details__action:hover {
  background: var(--surface-2);
  color: var(--text);
}

.details__action--danger {
  border-color: var(--err);
  color: var(--err);
}

.details__action--danger:hover {
  background: var(--err-soft);
}

.details__empty {
  margin: 0;
  font-size: var(--fs-13);
}

.member-dialog {
  width: min(420px, calc(100vw - 40px));
  padding: 20px;
}

.member-dialog__title {
  margin-bottom: 8px;
  font-size: var(--fs-20);
}

.member-dialog__text {
  margin-bottom: 12px;
  font-size: var(--fs-14);
  color: var(--text-2);
}

.member-dialog__error {
  margin: 0 0 12px;
  padding: 8px 10px;
  border: 1px solid var(--err);
  border-radius: var(--radius-md);
  background: var(--err-soft);
  font-size: var(--fs-13);
}

.member-dialog__actions {
  display: flex;
  gap: 8px;
  justify-content: flex-end;
}
</style>
