<script setup lang="ts">
/**
 * One message (`FR-15`, `FR-17` … `FR-25`): grouped bubble, media, reactions,
 * the hover menu, inline edit, delete confirmation and the deleted tombstone.
 * Pure text is never injected as HTML; mentions render as buttons, transcripts
 * as text.
 */
import { computed, nextTick, ref, watch } from "vue";
import type { Attachment, Reaction, UserId } from "../../shared/types";
import type { MessageView } from "./types";
import AgentBadge from "../ui/AgentBadge.vue";
import Avatar from "../ui/Avatar.vue";
import { absoluteTime } from "../ui/format";
import { announce } from "../ui/status";
import DialogShell from "./DialogShell.vue";
import FlairBadge from "./FlairBadge.vue";
import GifTile from "./GifTile.vue";
import Icon from "./Icon.vue";
import MessageActions from "./MessageActions.vue";
import MessageBody from "./MessageBody.vue";
import ReactionChip from "./ReactionChip.vue";
import ReadAloudBar from "./ReadAloudBar.vue";
import TranscriptView from "./TranscriptView.vue";
import VoicePlayer from "./VoicePlayer.vue";
import { startReadAloud } from "./read-aloud";
import type { ViewerItem } from "./ImageViewer.vue";
import type { KnownPerson } from "./types";
import { clockTime } from "./present";
import { useChat } from "./store";
import {
  PIN_COST,
  UNPIN_COST,
  ensurePins,
  governanceError,
  isInsufficientTokens,
  pinsByConversation,
  pinMessage,
  unpinMessage,
} from "./governance";

const props = defineProps<{
  message: MessageView;
  author: KnownPerson | undefined;
  meId: number;
  amAdmin: boolean;
  grouped: boolean;
  showName: boolean;
}>();

const emit = defineEmits<{
  "open-image": [items: ViewerItem[], index: number];
  profile: [userId: UserId];
  "open-picker": [messageId: number];
}>();

const chat = useChat();

const own = computed(() => props.message.authorId === props.meId);
const deleted = computed(() => props.message.deletedAt !== null);
const authorName = computed(() => props.author?.displayName ?? "Someone");
const isAgent = computed(() => props.author?.kind === "agent");
const edited = computed(() => props.message.editedAt !== null);
const canEdit = computed(() => own.value && props.message.body.trim() !== "");
const canDelete = computed(() => own.value || props.amAdmin);
const canReadAloud = computed(() => !deleted.value && props.message.body.trim() !== "");

// --- pin -------------------------------------------------------------------

const pinned = computed(() =>
  (pinsByConversation[props.message.conversationId] ?? []).some(
    (pin) => pin.messageId === props.message.id,
  ),
);
const pinBusy = ref(false);
const pinError = ref<string | null>(null);

watch(
  () => props.message.conversationId,
  (conversationId) => {
    if (conversationId > 0) void ensurePins(conversationId);
  },
  { immediate: true },
);

async function togglePin(): Promise<void> {
  if (pinBusy.value || deleted.value) return;
  pinBusy.value = true;
  pinError.value = null;
  try {
    if (pinned.value) {
      await unpinMessage(props.message.id, props.message.conversationId);
      announce("Message unpinned.");
    } else {
      await pinMessage(props.message.id, props.message.conversationId);
      announce("Message pinned.");
    }
  } catch (cause) {
    if (isInsufficientTokens(cause)) {
      pinError.value = pinned.value
        ? `Not enough tokens. Unpinning costs ${UNPIN_COST} tokens.`
        : `Not enough tokens. Pinning costs ${PIN_COST} tokens.`;
    } else {
      pinError.value = governanceError(cause, "The pin didn't change.");
    }
  } finally {
    pinBusy.value = false;
  }
}

const imageAttachments = computed<Attachment[]>(() =>
  props.message.attachments.filter((attachment) => attachment.kind === "image" || attachment.kind === "gif"),
);
const voiceAttachments = computed<Attachment[]>(() =>
  props.message.attachments.filter((attachment) => attachment.kind === "voice"),
);
const mediaClass = computed(() => {
  const count = imageAttachments.value.length;
  if (count <= 1) return "media--single";
  return count === 2 ? "media--pair" : "media--grid";
});

const viewerItems = computed<ViewerItem[]>(() =>
  imageAttachments.value.map((attachment) => ({
    url: attachment.url,
    kind: attachment.kind === "gif" ? "gif" : "image",
    alt: `${attachment.kind === "gif" ? "GIF" : "Photo"} sent by ${authorName.value} on ${absoluteTime(props.message.createdAt)}`,
  })),
);

function thumbUrl(attachment: Attachment): string {
  return `${attachment.url}?size=thumb`;
}

function openMedia(index: number): void {
  emit("open-image", viewerItems.value, index);
}

function reactionUsers(reaction: Reaction): KnownPerson[] {
  return reaction.userIds.map(
    (id) =>
      chat.personOf(id) ?? {
        id,
        handle: `user${id}`,
        displayName: `User ${id}`,
        avatarUrl: null,
      },
  );
}

function reactionMine(reaction: Reaction): boolean {
  return reaction.userIds.includes(props.meId);
}

/** Tapping a message (not its controls or text links) reveals its actions on touch. */
function focusRow(event: MouseEvent): void {
  const target = event.target;
  if (target instanceof Element && target.closest("button, a, input, textarea, audio")) return;
  const row = event.currentTarget;
  if (row instanceof HTMLElement) row.focus({ preventScroll: true });
}

// --- edit ------------------------------------------------------------------

const editing = ref(false);
const editText = ref("");
const saving = ref(false);
const editError = ref<string | null>(null);
const editor = ref<HTMLTextAreaElement | null>(null);

function startEdit(): void {
  editText.value = props.message.body;
  editError.value = null;
  editing.value = true;
  void nextTick(() => {
    const element = editor.value;
    if (element === null) return;
    element.focus();
    element.setSelectionRange(element.value.length, element.value.length);
    autosize(element);
  });
}

function onEditInput(event: Event): void {
  const target = event.target;
  if (target instanceof HTMLTextAreaElement) autosize(target);
}

function autosize(element: HTMLTextAreaElement): void {
  element.style.height = "auto";
  element.style.height = `${Math.min(element.scrollHeight, 320)}px`;
}

function cancelEdit(): void {
  editing.value = false;
  editError.value = null;
}

async function saveEdit(): Promise<void> {
  const body = editText.value.trim();
  if (body === "" || saving.value) return;
  if (body === props.message.body) {
    editing.value = false;
    return;
  }
  saving.value = true;
  editError.value = null;
  try {
    await chat.editMessage(props.message.id, body);
    editing.value = false;
    announce("Message edited.");
  } catch (cause) {
    editError.value = cause instanceof Error ? cause.message : "The edit didn't save.";
  } finally {
    saving.value = false;
  }
}

function onEditKeydown(event: KeyboardEvent): void {
  if (event.key === "Escape") {
    event.preventDefault();
    cancelEdit();
  } else if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    void saveEdit();
  }
}

// --- delete ----------------------------------------------------------------

const confirmDelete = ref(false);
const deleting = ref(false);
const deleteError = ref<string | null>(null);

function openDelete(): void {
  deleteError.value = null;
  confirmDelete.value = true;
}

async function remove(): Promise<void> {
  if (deleting.value) return;
  deleting.value = true;
  deleteError.value = null;
  try {
    await chat.deleteMessage(props.message.id);
    confirmDelete.value = false;
    announce("Message deleted for everyone.");
  } catch (cause) {
    deleteError.value = cause instanceof Error ? cause.message : "The delete failed.";
  } finally {
    deleting.value = false;
  }
}
</script>

<template>
  <li
    :id="`message-${message.id}`"
    class="message-row"
    :class="{
      'message-row--own': own,
      'message-row--grouped': grouped,
      'message-row--deleted': deleted,
    }"
    tabindex="-1"
    @click="focusRow"
  >
    <span class="message-row__avatar">
      <Avatar
        v-if="!grouped"
        :url="author?.avatarUrl ?? null"
        :name="authorName"
        :size="32"
      />
    </span>

    <div class="message-row__body">
      <p
        v-if="(showName || isAgent) && !grouped && !own"
        class="message-row__author"
      >
        {{ authorName }}
        <FlairBadge :user-id="message.authorId" />
        <AgentBadge v-if="isAgent" label="AGENT" />
      </p>

      <div class="bubble" :class="{ 'bubble--own': own, 'bubble--deleted': deleted }">
        <p v-if="deleted" class="bubble__tombstone">
          <Icon name="trash" :size="14" /> This message was deleted.
        </p>

        <template v-else-if="editing">
          <textarea
            ref="editor"
            v-model="editText"
            class="bubble__editor"
            aria-label="Edit message"
            rows="1"
            @input="onEditInput"
            @keydown="onEditKeydown"
          ></textarea>
          <p v-if="editError" class="bubble__error" role="alert">{{ editError }}</p>
          <div class="bubble__edit-actions">
            <button type="button" class="bubble__button" @click="cancelEdit">Cancel</button>
            <button
              type="button"
              class="bubble__button bubble__button--primary"
              :disabled="saving || editText.trim() === ''"
              @click="saveEdit"
            >
              {{ saving ? "Saving…" : "Save" }}
            </button>
          </div>
        </template>

        <template v-else>
          <MessageBody v-if="message.body.trim() !== ''" :body="message.body" @profile="emit('profile', $event)" />

          <div v-if="imageAttachments.length > 0" class="media" :class="mediaClass">
            <template v-for="(attachment, index) in imageAttachments" :key="attachment.id">
              <GifTile
                v-if="attachment.kind === 'gif'"
                :url="attachment.url"
                :width="attachment.width"
                :height="attachment.height"
                :alt="viewerItems[index]?.alt ?? 'GIF'"
                @open="openMedia(index)"
              />
              <button
                v-else
                type="button"
                class="media__image"
                :aria-label="viewerItems[index]?.alt ?? 'Open photo'"
                @click="openMedia(index)"
              >
                <img
                  :src="thumbUrl(attachment)"
                  :alt="viewerItems[index]?.alt ?? ''"
                  :width="attachment.width ?? undefined"
                  :height="attachment.height ?? undefined"
                  loading="lazy"
                  decoding="async"
                />
              </button>
            </template>
          </div>

          <div v-for="attachment in voiceAttachments" :key="attachment.id" class="voice-wrap">
            <VoicePlayer
              :attachment="attachment"
              :author-name="authorName"
              :message-id="message.id"
              :conversation-id="message.conversationId"
            />
            <TranscriptView :attachment-id="attachment.id" />
          </div>
        </template>

        <div v-if="!editing" class="bubble__meta">
          <time :datetime="new Date(message.createdAt).toISOString()" :title="absoluteTime(message.createdAt)">
            {{ clockTime(message.createdAt) }}
          </time>
          <span v-if="pinned && !deleted" class="bubble__pinned" title="Pinned">
            <Icon name="pin" :size="12" />
            <span class="visually-hidden">Pinned</span>
          </span>
          <span v-if="edited && !deleted" class="bubble__edited">edited</span>
        </div>
      </div>

      <ReadAloudBar
        v-if="message.body.trim() !== '' && !deleted"
        :message-id="message.id"
        :text="message.body"
      />

      <p v-if="pinError" class="message-row__error" role="alert">{{ pinError }}</p>

      <div v-if="message.reactions.length > 0 && !deleted" class="message-row__reactions">
        <ReactionChip
          v-for="(reaction, reactionIndex) in message.reactions"
          :key="reaction.emoji"
          :emoji="reaction.emoji"
          :count="reaction.userIds.length"
          :mine="reactionMine(reaction)"
          :users="reactionUsers(reaction)"
          :tooltip-id="`reaction-tip-${message.id}-${reactionIndex}`"
          @toggle="chat.toggleReaction(message.id, $event)"
        />
      </div>
    </div>

    <div v-if="!deleted && !editing" class="message-row__actions">
      <MessageActions
        :can-edit="canEdit"
        :can-delete="canDelete"
        :can-read-aloud="canReadAloud"
        :can-pin="!deleted"
        :is-pinned="pinned"
        :pin-busy="pinBusy"
        :align="own ? 'end' : 'start'"
        @read-aloud="startReadAloud(message.id, message.body)"
        @react="chat.toggleReaction(message.id, $event)"
        @more="emit('open-picker', message.id)"
        @edit="startEdit"
        @delete="openDelete"
        @pin="togglePin"
        @unpin="togglePin"
      />
    </div>

    <DialogShell v-if="confirmDelete" labelledby="delete-message-heading" @close="confirmDelete = false">
      <div class="confirm">
        <h2 id="delete-message-heading" class="confirm__title">Delete this message?</h2>
        <p class="confirm__text">
          It disappears for everyone — chat, search and transcripts. This can't be undone.
        </p>
        <p v-if="deleteError" class="confirm__error" role="alert">{{ deleteError }}</p>
        <div class="confirm__actions">
          <button type="button" class="button button--quiet" data-autofocus @click="confirmDelete = false">
            Cancel
          </button>
          <button type="button" class="button button--danger" :disabled="deleting" @click="remove">
            {{ deleting ? "Deleting…" : "Delete for everyone" }}
          </button>
        </div>
      </div>
    </DialogShell>
  </li>
</template>

<style scoped>
.message-row {
  position: relative;
  display: flex;
  gap: 8px;
  align-items: flex-end;
  padding: 1px 8px;
  scroll-margin: 80px;
}

.message-row--grouped {
  padding-top: 0;
}

.message-row--own {
  flex-direction: row-reverse;
}

.message-row:focus-visible {
  outline: var(--focus-ring-width) solid var(--focus-ring);
  outline-offset: -2px;
  border-radius: var(--radius-md);
}

.message-row__avatar {
  display: block;
  flex: none;
  width: 32px;
}

.message-row__body {
  display: flex;
  flex-direction: column;
  max-width: min(70ch, 78%);
  min-width: 0;
}

.message-row--own .message-row__body {
  align-items: flex-end;
}

.message-row__author {
  display: flex;
  gap: 6px;
  align-items: center;
  margin: 0 0 2px 10px;
  font-size: var(--fs-12);
  font-weight: var(--fw-600);
  color: var(--text-2);
}

.bubble {
  max-width: 100%;
  padding: 7px 11px 6px;
  border: 1px solid var(--line);
  border-radius: var(--radius-lg);
  border-bottom-left-radius: var(--radius-sm);
  background: var(--surface-1);
  color: var(--text);
  font-size: var(--fs-15);
  line-height: 1.45;
}

.bubble--own {
  background: var(--surface-2);
  border-color: var(--accent);
  border-bottom-left-radius: var(--radius-lg);
  border-bottom-right-radius: var(--radius-sm);
}

.bubble--deleted {
  border-style: dashed;
  color: var(--text-2);
  font-style: italic;
}

.bubble__pinned {
  display: inline-flex;
  align-items: center;
  color: var(--text-2);
}

.message-row__error {
  margin: 4px 4px 0;
  padding: 4px 8px;
  border: 1px solid var(--err);
  border-radius: var(--radius-sm);
  background: var(--err-soft);
  font-size: var(--fs-12);
}

.message-row--grouped .bubble {
  border-top-left-radius: var(--radius-md);
}

.message-row--own.message-row--grouped .bubble {
  border-top-left-radius: var(--radius-lg);
  border-top-right-radius: var(--radius-md);
}

.bubble__tombstone {
  display: flex;
  gap: 6px;
  align-items: center;
  margin: 0;
  font-size: var(--fs-13);
}

.bubble__meta {
  display: flex;
  gap: 6px;
  align-items: baseline;
  justify-content: flex-end;
  margin-top: 2px;
  font-size: var(--fs-11);
  color: var(--text-2);
}

.message-row--own .bubble__meta {
  color: var(--text-2);
}

.bubble__edited {
  font-style: italic;
}

.media {
  display: grid;
  gap: 4px;
  margin: 6px 0 2px;
}

.media--single {
  grid-template-columns: minmax(0, 340px);
  justify-content: start;
}

.message-row--own .media--single {
  justify-content: end;
}

.media--pair,
.media--grid {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

.media__image {
  display: block;
  padding: 0;
  border: 0;
  border-radius: var(--radius-md);
  background: var(--surface-2);
  overflow: hidden;
  cursor: zoom-in;
}

.media__image img {
  display: block;
  width: 100%;
  max-height: 320px;
  object-fit: cover;
}

.media--single .media__image img {
  max-width: 340px;
  max-height: 340px;
}

.voice-wrap {
  margin-top: 4px;
}

.message-row__reactions {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-top: 4px;
}

.message-row__actions {
  position: absolute;
  top: -14px;
  left: 48px;
  z-index: 4;
}

.message-row--own .message-row__actions {
  right: 12px;
  left: auto;
}

.bubble__editor {
  width: min(60ch, 100%);
  min-height: 2.6em;
  padding: 4px 6px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-sm);
  background: var(--bg);
  color: var(--text);
  font: inherit;
  resize: vertical;
}

.bubble__edit-actions {
  display: flex;
  gap: 6px;
  justify-content: flex-end;
  margin-top: 6px;
}

.bubble__button {
  padding: 3px 10px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-pill);
  background: transparent;
  color: var(--text);
  font: inherit;
  font-size: var(--fs-12);
  cursor: pointer;
}

.bubble__button--primary {
  border-color: var(--accent);
  background: var(--accent);
  color: var(--accent-ink);
}

.bubble__button:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.bubble__error {
  margin: 4px 0 0;
  color: var(--err);
  font-size: var(--fs-12);
}

.confirm {
  width: min(420px, calc(100vw - 40px));
  padding: 20px;
}

.confirm__title {
  margin-bottom: 8px;
  font-size: var(--fs-20);
}

.confirm__text {
  margin-bottom: 12px;
  font-size: var(--fs-14);
  color: var(--text-2);
}

.confirm__error {
  margin: 0 0 12px;
  padding: 8px 10px;
  border: 1px solid var(--err);
  border-radius: var(--radius-md);
  background: var(--err-soft);
  font-size: var(--fs-13);
}

.confirm__actions {
  display: flex;
  gap: 8px;
  justify-content: flex-end;
}

@media (max-width: 600px) {
  .message-row__body {
    max-width: 86%;
  }

  .message-row {
    padding: 1px 4px;
  }
}
</style>
