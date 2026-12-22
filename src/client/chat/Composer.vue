<script setup lang="ts">
/**
 * The composer (`FR-15` … `FR-19`, `FR-26`, `FR-40`).
 *
 * Autosizing textarea, Enter to send / Shift+Enter for a newline, emoji picker
 * with search and recents, image/GIF attachments by picker, drag-drop or paste,
 * an audio-file path for browsers without MediaRecorder, `@` autocomplete from
 * the conversation's members, a character counter from 7,500, and a disabled
 * state that names the channel rule blocking posting.
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import type { MiniAppView } from "../../shared/types";
import { ApiError } from "../api";
import LiveSessionsStrip from "../miniapps/LiveSessionsStrip.vue";
import {
  appsByConversation,
  appsError,
  appsLoading,
  ensureApps,
  launchMiniApp,
} from "../miniapps/store";
import { miniAppIconUrl } from "../miniapps/urls";
import { useSession } from "../session";
import { announce } from "../ui/status";
import ActivityStrip from "./ActivityStrip.vue";
import EmojiPicker from "./EmojiPicker.vue";
import GifPanel from "./GifPanel.vue";
import Icon from "./Icon.vue";
import VoiceRecorder from "./VoiceRecorder.vue";
import { registerComposerDraftHost } from "./draft-bridge";
import { isDeepFryableDraft, swapDraftAttachment } from "./draft-swap";
import { uploadFile, uploadGifUrl, UploadFailure } from "./media";
import type { ConversationSummary, DraftAttachment, KnownPerson } from "./types";
import { useChat } from "./store";

const props = defineProps<{ summary: ConversationSummary; title: string }>();

const MAX_BODY = 8_000;
const COUNTER_AT = 7_500;
const MAX_ATTACHMENTS = 4;

const chat = useChat();
const session = useSession();

const text = ref("");
const attachments = ref<DraftAttachment[]>([]);
const uploading = ref(0);
const uploadFraction = ref(0);
const uploadError = ref<string | null>(null);
const busyAttachments = computed(() => uploading.value > 0);

const emojiOpen = ref(false);
const attachOpen = ref(false);
const gifOpen = ref(false);
const miniAppsOpen = ref(false);
const openingAppId = ref<string | null>(null);
const miniAppOpenError = ref<string | null>(null);
const recorderOpen = ref(false);
const deepFryOpeningId = ref<number | null>(null);
const deepFryError = ref<string | null>(null);

const miniAppsOptions = computed<MiniAppView[]>(() =>
  (appsByConversation[props.summary.id] ?? []).filter((app) => app.enabled),
);
const deepFryApp = computed<MiniAppView | undefined>(() =>
  miniAppsOptions.value.find((app) => app.id === "deepfry"),
);
const miniAppsLoading = computed(() => appsLoading[props.summary.id] === true);
const miniAppsDisplayError = computed(
  () => miniAppOpenError.value ?? appsError[props.summary.id] ?? null,
);

const textarea = ref<HTMLTextAreaElement | null>(null);
const emojiButton = ref<HTMLButtonElement | null>(null);
const fileInput = ref<HTMLInputElement | null>(null);
const dropActive = ref(false);
const composing = ref(false);
let recordingTimer = 0;
const localBlobs = new Map<number, Blob>();
let releaseDraftHost: (() => void) | null = null;

const mentionOpen = ref(false);
const mentionItems = ref<KnownPerson[]>([]);
const mentionIndex = ref(0);
const mentionStart = ref(0);

const bodyLength = computed(() => [...text.value].length);
const overLimit = computed(() => bodyLength.value > MAX_BODY);
const showCounter = computed(() => bodyLength.value >= COUNTER_AT);

const isAdmin = computed(() => session.me.value?.user.isAdmin === true);

const blockedReason = computed<string | null>(() => {
  if (props.summary.isArchived && !isAdmin.value) {
    return props.summary.kind === "channel"
      ? "This channel is archived and read-only."
      : "This conversation is read-only.";
  }
  if (props.summary.kind === "channel" && props.summary.postPolicy === "admins" && !isAdmin.value) {
    return "Only admins can post in this channel.";
  }
  return null;
});

const canSend = computed(
  () =>
    blockedReason.value === null &&
    !busyAttachments.value &&
    !overLimit.value &&
    (text.value.trim() !== "" || attachments.value.length > 0),
);

const placeholder = computed(() => blockedReason.value ?? `Message ${props.title}`);

function autosize(element: HTMLTextAreaElement | null = textarea.value): void {
  if (element === null) return;
  element.style.height = "auto";
  element.style.height = `${Math.min(element.scrollHeight, 220)}px`;
}

function focusTextarea(): void {
  void nextTick(() => {
    textarea.value?.focus();
    autosize();
  });
}

// --- mentions --------------------------------------------------------------

function closeMention(): void {
  mentionOpen.value = false;
  mentionItems.value = [];
  mentionIndex.value = 0;
}

function detectMention(): void {
  const element = textarea.value;
  if (element === null) {
    closeMention();
    return;
  }
  const caret = element.selectionStart ?? 0;
  const before = text.value.slice(0, caret);
  const match = /@([a-z0-9_]*)$/i.exec(before);
  if (match === null) {
    closeMention();
    return;
  }
  const query = (match[1] ?? "").toLowerCase();
  const candidates: KnownPerson[] = props.summary.members
    .filter((member) => member.id !== chat.meId())
    .filter(
      (member) =>
        query === "" ||
        member.handle.toLowerCase().includes(query) ||
        member.displayName.toLowerCase().includes(query),
    )
    .slice(0, 8);
  mentionStart.value = caret - query.length - 1;
  mentionItems.value = candidates;
  mentionIndex.value = Math.min(mentionIndex.value, Math.max(0, candidates.length - 1));
  mentionOpen.value = candidates.length > 0;
}

function chooseMention(person: KnownPerson): void {
  const element = textarea.value;
  if (element === null) return;
  const caret = element.selectionStart ?? text.value.length;
  const head = text.value.slice(0, mentionStart.value);
  const tail = text.value.slice(caret);
  const inserted = `@${person.handle} `;
  text.value = `${head}${inserted}${tail}`;
  closeMention();
  void nextTick(() => {
    const position = head.length + inserted.length;
    element.focus();
    element.setSelectionRange(position, position);
    autosize();
  });
}

// --- emoji -----------------------------------------------------------------

function insertEmoji(char: string): void {
  const element = textarea.value;
  const start = element?.selectionStart ?? text.value.length;
  const end = element?.selectionEnd ?? text.value.length;
  text.value = `${text.value.slice(0, start)}${char}${text.value.slice(end)}`;
  void nextTick(() => {
    element?.focus();
    const position = start + char.length;
    element?.setSelectionRange(position, position);
    autosize();
  });
}

function closeEmoji(returnFocus = false): void {
  emojiOpen.value = false;
  if (returnFocus) emojiButton.value?.focus();
}

// --- popovers --------------------------------------------------------------

function closePopovers(): void {
  emojiOpen.value = false;
  attachOpen.value = false;
  gifOpen.value = false;
  miniAppsOpen.value = false;
}

function onDocumentPointerDown(event: PointerEvent): void {
  if (!emojiOpen.value && !attachOpen.value && !gifOpen.value && !miniAppsOpen.value) return;
  const target = event.target;
  if (target instanceof Element && target.closest(".composer")) return;
  closePopovers();
}

function onDocumentKeydown(event: KeyboardEvent): void {
  if (event.key !== "Escape") return;
  if (emojiOpen.value || attachOpen.value || gifOpen.value || miniAppsOpen.value) {
    closePopovers();
    emojiButton.value?.focus();
  }
}

onMounted(() => {
  document.addEventListener("pointerdown", onDocumentPointerDown, true);
  document.addEventListener("keydown", onDocumentKeydown);
  releaseDraftHost = registerComposerDraftHost({
    conversationId: () => props.summary.id,
    blobOf: (attachmentId) => localBlobs.get(attachmentId) ?? null,
    localUrlOf: (attachmentId) =>
      attachments.value.find((draft) => draft.id === attachmentId)?.localUrl ?? null,
    applyAttachment: (sourceId, attachment, blob) => {
      const localUrl =
        blob !== null &&
        typeof URL !== "undefined" &&
        typeof URL.createObjectURL === "function"
          ? URL.createObjectURL(blob)
          : null;
      const result = swapDraftAttachment(attachments.value, sourceId, attachment, localUrl);
      if (result.removed !== null) {
        revoke(result.removed);
        localBlobs.delete(result.removed.id);
      }
      if (blob !== null) localBlobs.set(attachment.id, blob);
      attachments.value = result.drafts;
    },
  });
});

onBeforeUnmount(() => {
  document.removeEventListener("pointerdown", onDocumentPointerDown, true);
  document.removeEventListener("keydown", onDocumentKeydown);
  window.clearInterval(recordingTimer);
  recordingTimer = 0;
  releaseDraftHost?.();
  releaseDraftHost = null;
  localBlobs.clear();
  for (const attachment of attachments.value) revoke(attachment);
});

// --- attachments -----------------------------------------------------------

function revoke(attachment: DraftAttachment): void {
  if (typeof attachment.localUrl === "string" && attachment.localUrl.startsWith("blob:")) {
    URL.revokeObjectURL(attachment.localUrl);
  }
}

function uploadMessage(cause: unknown): string {
  if (cause instanceof UploadFailure) {
    if (cause.code === "voice_too_long") return "Voice notes are limited to 10 minutes.";
    if (cause.status === 413) return "That file is too large (25 MB maximum).";
    if (cause.status === 415) {
      return "That file isn't a photo, GIF or audio recording this server can read. iPhone photos should export as JPEG.";
    }
    if (cause.status === 429) return "Too many uploads just now; wait a minute.";
    return cause.message;
  }
  return cause instanceof Error ? cause.message : "The upload failed.";
}

async function addFiles(files: File[]): Promise<void> {
  const imageFiles = files.filter((file) => file.type.startsWith("image/"));
  if (imageFiles.length < files.length) {
    announce("Only images and GIFs can be attached here.");
  }
  const room = MAX_ATTACHMENTS - attachments.value.length;
  if (room <= 0) {
    announce(`A message can carry ${MAX_ATTACHMENTS} images.`);
    return;
  }
  const accepted = imageFiles.slice(0, room);
  if (accepted.length < imageFiles.length) {
    announce(`Only ${MAX_ATTACHMENTS} images fit in one message.`);
  }
  for (const file of accepted) {
    uploading.value += 1;
    uploadFraction.value = 0;
    uploadError.value = null;
    try {
      const kind = file.type === "image/gif" ? "gif" : "photo";
      const draft = await uploadFile(file, kind, (fraction) => {
        uploadFraction.value = fraction;
      });
      localBlobs.set(draft.id, file);
      attachments.value = [
        ...attachments.value,
        { ...draft, localUrl: URL.createObjectURL(file) },
      ];
    } catch (cause) {
      uploadError.value = uploadMessage(cause);
      announce(uploadError.value);
    } finally {
      uploading.value = Math.max(0, uploading.value - 1);
      if (uploading.value === 0) uploadFraction.value = 1;
    }
  }
}

function onFilesPicked(event: Event): void {
  const target = event.target;
  if (!(target instanceof HTMLInputElement)) return;
  const files = [...(target.files ?? [])];
  target.value = "";
  if (files.length > 0) void addFiles(files);
}

function onDrop(event: DragEvent): void {
  dropActive.value = false;
  const files = [...(event.dataTransfer?.files ?? [])];
  if (files.length > 0) void addFiles(files);
}

function onPaste(event: ClipboardEvent): void {
  const clipboard = event.clipboardData;
  if (clipboard === null) return;
  const files = [...clipboard.files].filter((file) => file.type.startsWith("image/"));
  if (files.length > 0) {
    event.preventDefault();
    void addFiles(files);
    return;
  }
  const pasted = clipboard.getData("text/plain").trim();
  if (/^https?:\/\/\S+\.(gif|webp)(\?\S*)?$/i.test(pasted)) {
    event.preventDefault();
    void addGifLink(pasted);
  }
}

async function addGifLink(url: string): Promise<void> {
  uploading.value += 1;
  uploadError.value = null;
  try {
    const draft = await uploadGifUrl(url);
    attachments.value = [...attachments.value, draft];
    announce("GIF added to your message.");
  } catch (cause) {
    uploadError.value = uploadMessage(cause);
    announce(uploadError.value);
  } finally {
    uploading.value = Math.max(0, uploading.value - 1);
  }
}

function onGifAdded(draft: DraftAttachment, localUrl: string | null): void {
  attachments.value = [...attachments.value, { ...draft, localUrl }];
  gifOpen.value = false;
}

function removeAttachment(attachment: DraftAttachment): void {
  revoke(attachment);
  localBlobs.delete(attachment.id);
  attachments.value = attachments.value.filter((entry) => entry.id !== attachment.id);
}

// --- sending ---------------------------------------------------------------

function onInput(event: Event): void {
  if (event.target instanceof HTMLTextAreaElement) autosize(event.target);
  detectMention();
  if (text.value.trim() !== "") chat.notifyTyping();
}

async function submit(): Promise<void> {
  if (mentionOpen.value) {
    const person = mentionItems.value[mentionIndex.value];
    if (person !== undefined) {
      chooseMention(person);
      return;
    }
  }
  if (!canSend.value) return;
  const body = text.value;
  const drafts = attachments.value;
  closePopovers();
  text.value = "";
  attachments.value = [];
  closeMention();
  void nextTick(() => autosize());
  const sent = await chat.sendMessage({ body, attachments: drafts });
  if (sent) focusTextarea();
}

async function onVoiceCompleted(
  attachment: DraftAttachment,
  localUrl: string,
  durationMs: number,
): Promise<void> {
  recorderOpen.value = false;
  await chat.sendMessage({
    body: "",
    attachments: [
      {
        ...attachment,
        durationMs: attachment.durationMs ?? durationMs,
        localUrl,
      },
    ],
  });
}

/**
 * Start/stop/cancel are announced immediately; while recording, a refresh every
 * four seconds keeps the server's six-second badge alive for long notes.
 */
function onRecording(active: boolean): void {
  if (props.summary.kind !== "dm" && props.summary.kind !== "group") return;
  chat.setRecording(props.summary.id, active);
  window.clearInterval(recordingTimer);
  recordingTimer = 0;
  if (!active) return;
  recordingTimer = window.setInterval(() => {
    chat.setRecording(props.summary.id, true);
  }, 4_000);
}

function onKeydown(event: KeyboardEvent): void {
  if (mentionOpen.value) {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      mentionIndex.value = (mentionIndex.value + 1) % mentionItems.value.length;
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      mentionIndex.value =
        (mentionIndex.value - 1 + mentionItems.value.length) % mentionItems.value.length;
      return;
    }
    if (event.key === "Enter" || event.key === "Tab") {
      const person = mentionItems.value[mentionIndex.value];
      if (person !== undefined) {
        event.preventDefault();
        chooseMention(person);
        return;
      }
    }
    if (event.key === "Escape") {
      event.preventDefault();
      closeMention();
      return;
    }
  }
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing && !composing.value) {
    event.preventDefault();
    void submit();
  }
}

function onOpenFilePicker(): void {
  attachOpen.value = false;
  fileInput.value?.click();
}

function openMiniAppsMenu(): void {
  attachOpen.value = false;
  emojiOpen.value = false;
  gifOpen.value = false;
  miniAppsOpen.value = true;
  miniAppOpenError.value = null;
  void ensureApps(props.summary.id, true).catch(() => undefined);
}

function reloadMiniApps(): void {
  miniAppOpenError.value = null;
  void ensureApps(props.summary.id, true).catch(() => undefined);
}

function iconUrl(app: MiniAppView): string | null {
  return miniAppIconUrl(app);
}

async function launchMiniAppFromMenu(app: MiniAppView): Promise<void> {
  if (openingAppId.value !== null) return;
  openingAppId.value = app.id;
  miniAppOpenError.value = null;
  try {
    await launchMiniApp(app.id, props.summary.id);
    miniAppsOpen.value = false;
  } catch (cause) {
    miniAppOpenError.value =
      cause instanceof Error && cause.message !== ""
        ? cause.message
        : "The mini-app couldn't start.";
    announce(miniAppOpenError.value);
  } finally {
    openingAppId.value = null;
  }
}

/** Loads the mini-app list once an image draft can offer Deep fry. */
watch(
  () => [props.summary.id, attachments.value.some((draft) => isDeepFryableDraft(draft))] as const,
  ([conversationId, hasImage]) => {
    if (hasImage) void ensureApps(conversationId).catch(() => undefined);
  },
  { immediate: true },
);

/** Opens the built-in Deep Fryer session on one image draft (FR-79). */
async function deepFryDraft(draft: DraftAttachment): Promise<void> {
  if (!isDeepFryableDraft(draft) || deepFryOpeningId.value !== null) return;
  deepFryOpeningId.value = draft.id;
  deepFryError.value = null;
  try {
    const apps = await ensureApps(props.summary.id).catch(() => null);
    const available = (
      apps ?? appsByConversation[props.summary.id] ?? []
    ).some((app) => app.id === "deepfry" && app.enabled);
    if (!available) {
      deepFryError.value = "The Deep Fryer isn't available in this conversation.";
      announce(deepFryError.value);
      return;
    }
    await launchMiniApp("deepfry", props.summary.id, { attachmentId: draft.id });
  } catch (cause) {
    if (
      cause instanceof ApiError &&
      (cause.status === 404 || cause.code === "app_disabled" || cause.code === "app_not_allowed")
    ) {
      deepFryError.value = "The Deep Fryer isn't available right now.";
    } else {
      deepFryError.value =
        cause instanceof Error && cause.message !== ""
          ? cause.message
          : "The Deep Fryer couldn't start.";
    }
    announce(deepFryError.value);
  } finally {
    deepFryOpeningId.value = null;
  }
}

function openRecorder(): void {
  closePopovers();
  recorderOpen.value = true;
}

function closeRecorder(): void {
  recorderOpen.value = false;
  focusTextarea();
}

const uploadPercent = computed(() => Math.round(uploadFraction.value * 100));
const counterLabel = computed(
  () => `${bodyLength.value.toLocaleString()} / ${MAX_BODY.toLocaleString()}`,
);
</script>

<template>
  <div class="composer">
    <LiveSessionsStrip :conversation-id="summary.id" />

    <ActivityStrip
      v-if="summary.kind === 'dm' || summary.kind === 'group'"
      :conversation-id="summary.id"
    />

    <VoiceRecorder
      v-if="recorderOpen"
      @completed="onVoiceCompleted"
      @recording="onRecording"
      @close="closeRecorder"
    />

    <form
      v-else
      class="composer__form"
      :class="{ 'composer__form--drop': dropActive }"
      aria-label="Message composer"
      @submit.prevent="submit"
      @dragover.prevent="dropActive = true"
      @dragleave="dropActive = false"
      @drop.prevent="onDrop"
    >
      <div v-if="attachments.length > 0 || busyAttachments" class="composer__attachments">
        <div v-for="attachment in attachments" :key="attachment.id" class="composer__attachment">
          <img
            v-if="attachment.localUrl && attachment.kind !== 'voice'"
            :src="attachment.localUrl"
            alt=""
            decoding="async"
          />
          <span v-else class="composer__attachment-kind">
            {{ attachment.kind === "voice" ? "🎤" : "GIF" }}
          </span>
          <button
            type="button"
            class="composer__attachment-remove"
            :aria-label="`Remove ${attachment.kind === 'voice' ? 'voice note' : 'image'}`"
            @click="removeAttachment(attachment)"
          >
            ×
          </button>
          <button
            v-if="isDeepFryableDraft(attachment) && deepFryApp !== undefined"
            type="button"
            class="composer__attachment-fry"
            :disabled="deepFryOpeningId !== null || openingAppId !== null"
            :aria-label="`Deep fry image ${attachment.id}`"
            @click="deepFryDraft(attachment)"
          >
            {{ deepFryOpeningId === attachment.id ? "Frying…" : "Deep fry" }}
          </button>
        </div>
        <div v-if="busyAttachments" class="composer__uploading" role="status">
          <span class="composer__progress" aria-hidden="true">
            <span class="composer__progress-fill" :style="{ width: `${uploadPercent}%` }"></span>
          </span>
          <span class="composer__uploading-text">Uploading {{ uploadPercent }}%</span>
        </div>
      </div>

      <p v-if="blockedReason !== null" class="composer__blocked" role="status">
        <Icon name="warning" :size="14" />
        {{ blockedReason }}
      </p>

      <div class="composer__row">
        <button
          ref="emojiButton"
          type="button"
          class="composer__button"
          aria-label="Add an emoji"
          :aria-expanded="emojiOpen"
          :disabled="blockedReason !== null"
          @click="emojiOpen = !emojiOpen; attachOpen = false; gifOpen = false; miniAppsOpen = false"
        >
          <Icon name="emoji" :size="20" />
        </button>

        <div class="composer__field">
          <label class="visually-hidden" for="composer-input">Message</label>
          <textarea
            id="composer-input"
            ref="textarea"
            v-model="text"
            class="composer__input"
            rows="1"
            name="message"
            :placeholder="placeholder"
            :disabled="blockedReason !== null || recorderOpen"
            :aria-invalid="overLimit"
            :aria-describedby="blockedReason !== null ? 'composer-blocked' : undefined"
            aria-autocomplete="list"
            :aria-expanded="mentionOpen"
            aria-controls="composer-mentions"
            :aria-activedescendant="
              mentionOpen ? `composer-mention-${mentionItems[mentionIndex]?.id ?? ''}` : undefined
            "
            @input="onInput"
            @keydown="onKeydown"
            @keyup="detectMention"
            @click="detectMention"
            @paste="onPaste"
            @compositionstart="composing = true"
            @compositionend="composing = false"
          ></textarea>

          <ul
            v-if="mentionOpen"
            id="composer-mentions"
            class="composer__mentions"
            role="listbox"
            aria-label="Mention a member"
          >
            <li
              v-for="(person, index) in mentionItems"
              :id="`composer-mention-${person.id}`"
              :key="person.id"
              role="option"
              :aria-selected="index === mentionIndex"
              class="composer__mention"
              @mousedown.prevent="chooseMention(person)"
            >
              <span class="composer__mention-name">{{ person.displayName }}</span>
              <span class="composer__mention-handle">@{{ person.handle }}</span>
            </li>
          </ul>
        </div>

        <button
          type="button"
          class="composer__button"
          aria-label="Attach a photo, GIF or mini-app"
          aria-haspopup="menu"
          :aria-expanded="attachOpen || miniAppsOpen"
          :disabled="blockedReason !== null || attachments.length >= MAX_ATTACHMENTS"
          @click="attachOpen = !attachOpen; emojiOpen = false; gifOpen = false; miniAppsOpen = false"
        >
          <Icon name="image" :size="20" />
        </button>

        <button
          type="button"
          class="composer__button"
          aria-label="Record a voice note"
          :disabled="blockedReason !== null"
          @click="openRecorder"
        >
          <Icon name="mic" :size="20" />
        </button>

        <button
          type="submit"
          class="composer__send"
          aria-label="Send message"
          :disabled="!canSend"
          title="Send (Enter)"
        >
          <Icon name="send" :size="18" />
        </button>
      </div>

      <div v-if="showCounter || uploadError !== null || deepFryError !== null" class="composer__meta">
        <span v-if="showCounter" class="composer__counter" :class="{ 'composer__counter--over': overLimit }">
          <span aria-hidden="true">{{ counterLabel }}</span>
          <span class="visually-hidden">
            {{ bodyLength }} of {{ MAX_BODY }} characters{{ overLimit ? ", too long to send" : "" }}
          </span>
        </span>
        <p v-if="uploadError !== null" class="composer__error" role="alert">
          {{ uploadError }}
          <button type="button" class="composer__dismiss" @click="uploadError = null">Dismiss</button>
        </p>
        <p v-if="deepFryError !== null" class="composer__error" role="alert">
          {{ deepFryError }}
          <button type="button" class="composer__dismiss" @click="deepFryError = null">Dismiss</button>
        </p>
      </div>

      <div v-if="emojiOpen" class="composer__popover composer__popover--emoji">
        <EmojiPicker @select="insertEmoji" @close="closeEmoji(true)" />
      </div>

      <div v-if="attachOpen" class="composer__popover composer__popover--menu" role="menu" aria-label="Attach">
        <button type="button" role="menuitem" class="composer__menu-item" @click="onOpenFilePicker">
          <Icon name="image" :size="18" /> Photo
        </button>
        <button
          type="button"
          role="menuitem"
          class="composer__menu-item"
          @click="attachOpen = false; gifOpen = true; miniAppsOpen = false"
        >
          <Icon name="gif" :size="18" /> GIF
        </button>
        <div class="composer__menu-sep" role="separator"></div>
        <button
          type="button"
          role="menuitem"
          class="composer__menu-item"
          @click="openMiniAppsMenu"
        >
          <Icon name="apps" :size="18" /> Mini-apps
        </button>
      </div>

      <div
        v-if="miniAppsOpen"
        class="composer__popover composer__popover--apps"
        role="menu"
        aria-label="Mini-apps"
      >
        <div class="composer__apps-head">
          <span>Mini-apps</span>
          <button type="button" class="composer__apps-close" aria-label="Close mini-apps" @click="miniAppsOpen = false">
            <Icon name="close" :size="14" />
          </button>
        </div>
        <p v-if="miniAppsOptions.length === 0 && miniAppsLoading" class="composer__apps-status">
          Loading…
        </p>
        <p
          v-else-if="miniAppsDisplayError !== null"
          class="composer__apps-status composer__apps-status--error"
          role="alert"
        >
          {{ miniAppsDisplayError }}
          <button type="button" class="composer__apps-retry" @click="reloadMiniApps">Retry</button>
        </p>
        <p v-else-if="miniAppsOptions.length === 0" class="composer__apps-status">
          No mini-apps enabled here yet.
        </p>
        <div v-else class="composer__apps-list">
          <button
            v-for="app in miniAppsOptions"
            :key="app.id"
            type="button"
            role="menuitem"
            class="composer__app"
            :disabled="openingAppId !== null"
            @click="launchMiniAppFromMenu(app)"
          >
            <span class="composer__app-icon" aria-hidden="true">
              <img v-if="iconUrl(app)" :src="iconUrl(app) ?? undefined" alt="" />
              <Icon v-else name="apps" :size="18" />
            </span>
            <span class="composer__app-text">
              <span class="composer__app-name">{{ app.name }}</span>
              <span class="composer__app-meta">
                {{ app.description || `${app.players.min}–${app.players.max} players` }}
              </span>
            </span>
            <Icon
              v-if="openingAppId === app.id"
              name="spinner"
              :size="14"
              class="composer__app-busy"
            />
          </button>
        </div>
      </div>

      <div v-if="gifOpen" class="composer__popover composer__popover--gif">
        <GifPanel @added="onGifAdded" @close="gifOpen = false" />
      </div>

      <div v-if="dropActive" class="composer__drop" aria-hidden="true">
        Drop images to attach them
      </div>
    </form>

    <input
      ref="fileInput"
      class="visually-hidden"
      type="file"
      accept="image/jpeg,image/png,image/webp,image/avif,image/gif"
      multiple
      aria-label="Choose photos or GIFs"
      @change="onFilesPicked"
    />

    <p id="composer-blocked" class="visually-hidden">{{ blockedReason ?? "" }}</p>
  </div>
</template>

<style scoped>
.composer {
  position: relative;
}

.composer__form {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.composer__form--drop {
  outline: 2px dashed var(--accent);
  outline-offset: 4px;
  border-radius: var(--radius-md);
}

.composer__attachments {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: flex-end;
}

.composer__attachment {
  position: relative;
  width: 56px;
  height: 56px;
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--surface-2);
  overflow: visible;
}

.composer__attachment img {
  display: block;
  width: 100%;
  height: 100%;
  border-radius: inherit;
  object-fit: cover;
}

.composer__attachment-kind {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 100%;
  font-size: var(--fs-14);
}

.composer__attachment-remove {
  position: absolute;
  top: -7px;
  right: -7px;
  width: 20px;
  height: 20px;
  border: 1px solid var(--line);
  border-radius: var(--radius-pill);
  background: var(--surface-1);
  color: var(--text);
  font: inherit;
  font-size: 13px;
  line-height: 1;
  cursor: pointer;
}

.composer__attachment-remove:hover {
  background: var(--err-soft);
}

.composer__attachment-fry {
  position: absolute;
  right: 2px;
  bottom: 2px;
  left: 2px;
  padding: 1px 2px;
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  background: var(--overlay);
  color: var(--text);
  font: inherit;
  font-size: 10px;
  line-height: 1.2;
  text-align: center;
  white-space: nowrap;
  cursor: pointer;
}

.composer__attachment-fry:hover:not(:disabled) {
  background: var(--surface-1);
}

.composer__attachment-fry:disabled {
  opacity: 0.6;
  cursor: default;
}

.composer__uploading {
  display: flex;
  flex-direction: column;
  gap: 3px;
  width: 120px;
}

.composer__progress {
  display: block;
  height: 6px;
  border-radius: var(--radius-pill);
  background: var(--surface-2);
  overflow: hidden;
}

.composer__progress-fill {
  display: block;
  height: 100%;
  background: var(--accent);
}

.composer__uploading-text {
  font-size: var(--fs-11);
  color: var(--text-2);
}

.composer__blocked {
  display: flex;
  gap: 6px;
  align-items: center;
  margin: 0;
  padding: 6px 10px;
  border: 1px dashed var(--line-strong);
  border-radius: var(--radius-md);
  font-size: var(--fs-13);
  color: var(--text-2);
}

.composer__row {
  display: flex;
  gap: 6px;
  align-items: flex-end;
}

.composer__button {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 38px;
  height: 38px;
  border: 1px solid transparent;
  border-radius: var(--radius-pill);
  background: transparent;
  color: var(--text-2);
  cursor: pointer;
}

.composer__button:hover:not(:disabled) {
  background: var(--surface-2);
  color: var(--text);
}

.composer__button:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.composer__field {
  position: relative;
  flex: 1;
  min-width: 0;
}

.composer__input {
  display: block;
  width: 100%;
  min-height: 38px;
  max-height: 220px;
  padding: 8px 10px;
  border: 1px solid var(--text-3);
  border-radius: var(--radius-lg);
  background: var(--surface-2);
  color: var(--text);
  font: inherit;
  font-size: var(--fs-14);
  line-height: 1.4;
  resize: none;
  overflow-y: auto;
}

.composer__input::placeholder {
  color: var(--text-2);
}

.composer__input:disabled {
  color: var(--text-disabled);
  cursor: not-allowed;
}

.composer__input[aria-invalid="true"] {
  border-color: var(--err);
}

.composer__send {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 38px;
  height: 38px;
  border: 1px solid var(--accent);
  border-radius: var(--radius-pill);
  background: var(--accent);
  color: var(--accent-ink);
  cursor: pointer;
}

.composer__send:disabled {
  border-color: var(--line-strong);
  background: var(--surface-2);
  color: var(--text-3);
  cursor: not-allowed;
}

.composer__meta {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
  justify-content: space-between;
}

.composer__counter {
  margin-left: auto;
  font-size: var(--fs-12);
  color: var(--text-2);
  font-variant-numeric: tabular-nums;
}

.composer__counter--over {
  color: var(--err);
  font-weight: var(--fw-600);
}

.composer__error {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
  margin: 0;
  padding: 6px 10px;
  border: 1px solid var(--err);
  border-radius: var(--radius-md);
  background: var(--err-soft);
  font-size: var(--fs-12);
}

.composer__dismiss {
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--text);
  font: inherit;
  font-size: var(--fs-12);
  text-decoration: underline;
  cursor: pointer;
}

.composer__popover {
  position: absolute;
  bottom: calc(100% + 8px);
  z-index: 30;
}

.composer__popover--emoji,
.composer__popover--menu {
  left: 0;
}

.composer__popover--gif {
  right: 0;
}

.composer__menu {
  display: flex;
  flex-direction: column;
}

.composer__menu-item {
  display: flex;
  gap: 8px;
  align-items: center;
  padding: 8px 12px;
  border: 0;
  border-radius: var(--radius-sm);
  background: var(--surface-1);
  color: var(--text);
  font: inherit;
  font-size: var(--fs-14);
  text-align: left;
  cursor: pointer;
}

.composer__menu-item:hover {
  background: var(--surface-2);
}

.composer__menu-sep {
  height: 1px;
  margin: 4px 0;
  background: var(--line);
}

.composer__popover--apps {
  left: 0;
  display: flex;
  flex-direction: column;
  width: min(320px, calc(100vw - 32px));
  max-height: min(380px, 55vh);
  padding: 4px;
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--surface-1);
  box-shadow: var(--shadow-modal);
}

.composer__apps-head {
  display: flex;
  flex: none;
  gap: 8px;
  align-items: center;
  justify-content: space-between;
  padding: 4px 4px 4px 8px;
  color: var(--text-2);
  font-size: var(--fs-12);
  font-weight: var(--fw-600);
}

.composer__apps-close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border: 0;
  border-radius: var(--radius-pill);
  background: transparent;
  color: var(--text-2);
  cursor: pointer;
}

.composer__apps-close:hover {
  background: var(--surface-2);
  color: var(--text);
}

.composer__apps-status {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
  margin: 0;
  padding: 8px;
  color: var(--text-2);
  font-size: var(--fs-13);
}

.composer__apps-status--error {
  color: var(--text);
}

.composer__apps-retry {
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--link);
  font: inherit;
  text-decoration: underline;
  cursor: pointer;
}

.composer__apps-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-height: 0;
  overflow-y: auto;
}

.composer__app {
  display: flex;
  gap: 8px;
  align-items: center;
  width: 100%;
  padding: 6px 8px;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text);
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.composer__app:hover:not(:disabled) {
  background: var(--surface-2);
}

.composer__app:disabled {
  color: var(--text-2);
  cursor: default;
}

.composer__app-icon {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  background: var(--surface-2);
  color: var(--text-2);
  overflow: hidden;
}

.composer__app-icon img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.composer__app-text {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
  line-height: 1.25;
}

.composer__app-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--fs-14);
  font-weight: var(--fw-600);
}

.composer__app-meta {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text-2);
  font-size: var(--fs-12);
}

.composer__app-busy {
  color: var(--text-2);
}

.composer__popover--menu {
  padding: 4px;
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--surface-1);
  box-shadow: var(--shadow-modal);
}

.composer__mentions {
  position: absolute;
  bottom: calc(100% + 4px);
  left: 0;
  z-index: 25;
  width: min(280px, 100%);
  max-height: 220px;
  overflow-y: auto;
  margin: 0;
  padding: 4px;
  list-style: none;
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--surface-1);
  box-shadow: var(--shadow-modal);
}

.composer__mention {
  display: flex;
  gap: 8px;
  align-items: baseline;
  justify-content: space-between;
  padding: 6px 8px;
  border-radius: var(--radius-sm);
  cursor: pointer;
}

.composer__mention[aria-selected="true"] {
  background: var(--surface-2);
}

.composer__mention-name {
  font-size: var(--fs-14);
}

.composer__mention-handle {
  font-size: var(--fs-12);
  color: var(--text-2);
}

.composer__drop {
  position: absolute;
  inset: -8px;
  z-index: 20;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 2px dashed var(--accent);
  border-radius: var(--radius-lg);
  background: var(--overlay);
  font-size: var(--fs-14);
  font-weight: var(--fw-600);
  pointer-events: none;
}

@media (max-width: 480px) {
  .composer__button {
    width: 34px;
    height: 34px;
  }

  .composer__input {
    min-height: 34px;
  }

  .composer__send {
    width: 34px;
    height: 34px;
  }
}
</style>
