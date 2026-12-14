<script setup lang="ts">
/**
 * The optimistic bubble (`FR-15`): the message appears before the server
 * answers, with a spinner while sending, and a retry when the send failed. Draft
 * attachments preview from their local blob because `/media/:id` 404s until the
 * send claims them.
 */
import { computed } from "vue";
import type { Attachment } from "../../shared/types";
import Avatar from "../ui/Avatar.vue";
import Icon from "./Icon.vue";
import VoicePlayer from "./VoicePlayer.vue";
import type { KnownPerson, PendingMessage } from "./types";
import { clockTime, durationLabel } from "./present";
import { useChat } from "./store";

const props = defineProps<{ pending: PendingMessage; author: KnownPerson | undefined }>();

const chat = useChat();

const authorName = computed(() => props.author?.displayName ?? "You");
const failed = computed(() => props.pending.status === "failed");

function asAttachment(entry: PendingMessage["attachments"][number]): Attachment {
  return {
    id: entry.id,
    kind: entry.kind,
    mime: entry.mime,
    bytes: entry.bytes,
    width: entry.width,
    height: entry.height,
    durationMs: entry.durationMs,
    url: entry.localUrl ?? entry.url,
  };
}
</script>

<template>
  <li class="pending-row" :class="{ 'pending-row--failed': failed }">
    <span class="pending-row__avatar">
      <Avatar :url="author?.avatarUrl ?? null" :name="authorName" :size="32" />
    </span>

    <div class="pending-row__body">
      <div class="pending-bubble">
        <span v-if="pending.body.trim() !== ''" class="pending-bubble__text">{{ pending.body }}</span>

        <div v-if="pending.attachments.length > 0" class="pending-bubble__media">
          <template v-for="attachment in pending.attachments" :key="attachment.id">
            <img
              v-if="attachment.kind !== 'voice' && attachment.localUrl"
              class="pending-bubble__image"
              :src="attachment.localUrl"
              alt="Attachment being sent"
              decoding="async"
            />
            <span v-else-if="attachment.kind === 'gif'" class="pending-bubble__image pending-bubble__image--empty">
              GIF
            </span>
            <div v-else-if="attachment.kind === 'voice'" class="pending-bubble__voice">
              <VoicePlayer :attachment="asAttachment(attachment)" :author-name="authorName" />
              <span class="pending-bubble__duration">{{ durationLabel(attachment.durationMs) }}</span>
            </div>
          </template>
        </div>

        <div class="pending-bubble__meta">
          <span v-if="!failed" class="pending-bubble__state" role="status">
            <Icon name="spinner" :size="12" /> Sending…
          </span>
          <template v-else>
            <span class="pending-bubble__error">{{ pending.error ?? "Not sent." }}</span>
            <button
              type="button"
              class="pending-bubble__retry"
              @click="chat.retryPending(pending.conversationId, pending.clientNonce)"
            >
              Retry
            </button>
          </template>
          <time :datetime="new Date(pending.createdAt).toISOString()">{{ clockTime(pending.createdAt) }}</time>
        </div>
      </div>
    </div>
  </li>
</template>

<style scoped>
.pending-row {
  display: flex;
  flex-direction: row-reverse;
  gap: 8px;
  align-items: flex-end;
  padding: 1px 8px;
}

.pending-row__avatar {
  flex: none;
  width: 32px;
}

.pending-row__body {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  max-width: min(70ch, 78%);
  min-width: 0;
}

.pending-bubble {
  max-width: 100%;
  padding: 7px 11px 6px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-lg);
  border-bottom-right-radius: var(--radius-sm);
  background: var(--surface-2);
  color: var(--text-2);
  font-size: var(--fs-15);
  line-height: 1.45;
}

.pending-row--failed .pending-bubble {
  border-color: var(--err);
  background: var(--err-soft);
  color: var(--text);
}

.pending-bubble__text {
  display: block;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.pending-bubble__media {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-top: 6px;
}

.pending-bubble__image {
  display: block;
  max-width: 240px;
  max-height: 240px;
  border-radius: var(--radius-md);
  object-fit: cover;
}

.pending-bubble__image--empty {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 120px;
  height: 80px;
  background: var(--surface-1);
  font-size: var(--fs-12);
  font-weight: var(--fw-600);
  color: var(--text-2);
}

.pending-bubble__voice {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.pending-bubble__duration {
  font-size: var(--fs-12);
  color: var(--text-2);
}

.pending-bubble__meta {
  display: flex;
  gap: 8px;
  align-items: center;
  justify-content: flex-end;
  margin-top: 4px;
  font-size: var(--fs-11);
  color: var(--text-2);
}

.pending-bubble__state {
  display: inline-flex;
  gap: 4px;
  align-items: center;
}

.pending-bubble__error {
  color: var(--err);
}

.pending-bubble__retry {
  padding: 1px 8px;
  border: 1px solid var(--err);
  border-radius: var(--radius-pill);
  background: transparent;
  color: var(--err);
  font: inherit;
  font-size: var(--fs-11);
  cursor: pointer;
}
</style>
