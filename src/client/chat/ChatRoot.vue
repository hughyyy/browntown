<script setup lang="ts">
/**
 * The chat surface's root: the shell's three panes filled with the conversation
 * list and directory, the thread, the details column and the composer, plus the
 * overlays (search, image viewer, group dialog, reaction picker, profile card)
 * and the realtime lifecycle.
 *
 * `/` opens the last conversation (or the empty state); `/c/<id>` is the deep
 * link. Switching conversations pushes `/c/<id>`, so Back and Forward walk the
 * conversations the reader visited.
 */
import { computed, onBeforeUnmount, onMounted, provide, ref, watch } from "vue";
import { RouterLink, useRoute, useRouter } from "vue-router";
import { request } from "../api";
import DirectoryPanel from "../directory/DirectoryPanel.vue";
import type { DirectoryUser } from "../directory/types";
import AppShell from "../layout/AppShell.vue";
import type { ShellApi } from "../layout/shell";
import MiniAppPanel from "../miniapps/MiniAppPanel.vue";
import { activePanel, closeActivePanel } from "../miniapps/store";
import { useSession } from "../session";
import Avatar from "../ui/Avatar.vue";
import { announce } from "../ui/status";
import { clearVoiceAutoplay } from "./autoplay";
import Composer from "./Composer.vue";
import ConversationDetails from "./ConversationDetails.vue";
import ConversationHeader from "./ConversationHeader.vue";
import ConversationList from "./ConversationList.vue";
import ChatProfileCard from "./ChatProfileCard.vue";
import DialogShell from "./DialogShell.vue";
import EmojiPicker from "./EmojiPicker.vue";
import ImageViewer, { type ViewerItem } from "./ImageViewer.vue";
import MessageList from "./MessageList.vue";
import NewGroupDialog from "./NewGroupDialog.vue";
import PollsPanel from "./PollsPanel.vue";
import { ensureSurface, surfaces } from "./governance";
import { stopReadAloud } from "./read-aloud";
import SearchOverlay from "./SearchOverlay.vue";
import ShellBridge from "./ShellBridge.vue";
import { VIEWER_OPEN } from "./viewer-context";
import { connectionState, startRealtime, stopRealtime } from "./realtime";
import { conversationTitle } from "./present";
import { useChat } from "./store";
import type { ConversationSummary } from "./types";

const LAST_CONVERSATION_KEY = "browntown.last-conversation";

const chat = useChat();
const session = useSession();
const route = useRoute();
const router = useRouter();

const { me, status, error, signedIn, load } = session;

const shell = ref<ShellApi | null>(null);
const currentSummary = chat.currentSummary;
const conversationError = chat.conversationError;
const loadingConversation = chat.loadingConversation;
const title = computed(() =>
  currentSummary.value === null ? "" : conversationTitle(currentSummary.value, chat.meId()),
);

const channelBackground = computed(() => {
  const summary = currentSummary.value;
  if (summary === null || summary.kind !== "channel") return null;
  return surfaces[summary.id]?.backgroundUrl ?? null;
});

watch(
  () => [currentSummary.value?.id ?? null, currentSummary.value?.kind ?? null] as const,
  ([id, kind]) => {
    if (id !== null && kind === "channel") void ensureSurface(id);
    if (activePanel.value !== null && activePanel.value.conversationId !== id) {
      closeActivePanel();
    }
  },
  { immediate: true },
);

const searchOpen = ref(false);
const viewer = ref<{ items: ViewerItem[]; index: number } | null>(null);
const reactionTarget = ref<number | null>(null);
const groupDialog = ref<{ prefill: number[] } | null>(null);
const profileUser = ref<DirectoryUser | null>(null);

provide(
  VIEWER_OPEN,
  computed(() => viewer.value !== null),
);

const connectionLabel = computed(() => {
  if (connectionState.value === "connecting") return "Connecting to BrownTown…";
  if (connectionState.value === "offline") return "Offline. Reconnecting…";
  return "Reconnecting… messages will catch up.";
});

function readLastConversation(): number | null {
  try {
    const raw = localStorage.getItem(LAST_CONVERSATION_KEY);
    if (raw === null) return null;
    const id = Number(raw);
    return Number.isInteger(id) && id > 0 ? id : null;
  } catch {
    return null;
  }
}

function rememberConversation(id: number): void {
  try {
    localStorage.setItem(LAST_CONVERSATION_KEY, String(id));
  } catch {
    // The device simply forgets; nothing else depends on it.
  }
}

/** The conversation named by `/c/:id`; null on `/`. */
function routeConversationId(): number | null {
  if (route.name !== "conversation") return null;
  const raw = route.params.id;
  const value = Array.isArray(raw) ? raw[0] : raw;
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}

function routeFor(id: number): { name: "conversation"; params: { id: string } } {
  return { name: "conversation", params: { id: String(id) } };
}

/** Opens a conversation, remembers it, and brings the thread pane forward. */
async function openById(id: number, mode: "push" | "none"): Promise<void> {
  await chat.openConversation(id);
  if (chat.currentId.value !== id) return;
  rememberConversation(id);
  const shellApi = shell.value;
  if (shellApi?.narrow) shellApi.show("thread");
  if (mode === "push" && routeConversationId() !== id) {
    void router.push(routeFor(id));
  }
}

/**
 * Brings the view in step with the address bar. `/c/:id` names one conversation;
 * `/` shows the last one without rewriting the URL. An unavailable deep link is
 * announced and falls back to `/`.
 */
async function syncRoute(): Promise<void> {
  if (route.name === "conversation") {
    const id = routeConversationId();
    if (id === null) {
      void router.replace({ name: "chat" });
      return;
    }
    if (id === chat.currentId.value) return;
    if (chat.conversationOf(id) === undefined) {
      if (chat.listsLoading.value || chat.listsError.value !== null) return;
      announce("That conversation isn't available to you.");
      void router.replace({ name: "chat" });
      return;
    }
    await openById(id, "none");
    return;
  }
  if (chat.currentId.value === null) {
    const remembered = readLastConversation();
    if (remembered !== null && chat.conversationOf(remembered) !== undefined) {
      await openById(remembered, "none");
    }
  }
}

function onOpen(id: number): void {
  void openById(id, "push");
}

async function openDm(user: DirectoryUser): Promise<void> {
  try {
    const summary = await chat.openDm(user.id);
    await openById(summary.id, "push");
  } catch (cause) {
    announce(cause instanceof Error ? cause.message : "That conversation couldn't open.");
  }
}

function onDirectoryMessage(user: DirectoryUser): void {
  if (user.id === chat.meId()) {
    announce("That's you.");
    return;
  }
  void openDm(user);
}

function onAddToGroup(user: DirectoryUser): void {
  groupDialog.value = { prefill: [user.id] };
}

function onProfileMessage(user: DirectoryUser): void {
  profileUser.value = null;
  void openDm(user);
}

function onProfileAddToGroup(user: DirectoryUser): void {
  profileUser.value = null;
  groupDialog.value = { prefill: [user.id] };
}

async function onGroupCreated(summary: ConversationSummary): Promise<void> {
  groupDialog.value = null;
  await openById(summary.id, "push");
}

let profileController: AbortController | null = null;

async function openProfile(userId: number): Promise<void> {
  profileController?.abort();
  const own = new AbortController();
  profileController = own;
  try {
    const answer = await request<{ user: DirectoryUser }>(`/api/users/${userId}`, {
      signal: own.signal,
    });
    profileUser.value = answer.user;
  } catch {
    announce("That profile couldn't load.");
  }
}

function onSearchJump(conversationId: number, messageId: number): void {
  searchOpen.value = false;
  void (async () => {
    await openById(conversationId, "push");
    await chat.focusMessage(conversationId, messageId);
  })();
}

function onOpenImage(items: ViewerItem[], index: number): void {
  viewer.value = { items, index };
}

function onOpenPicker(messageId: number): void {
  reactionTarget.value = messageId;
}

function pickReaction(emoji: string): void {
  const messageId = reactionTarget.value;
  reactionTarget.value = null;
  if (messageId !== null) void chat.toggleReaction(messageId, emoji);
}

function onRevoked(): void {
  announce("Your session was ended. Sign in again.");
  stopRealtime();
  session.clear();
  void router.replace({ name: "login", query: { next: "/", reason: "session_revoked" } });
}

function onGlobalKeydown(event: KeyboardEvent): void {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    searchOpen.value = true;
  }
}

async function openInitial(): Promise<void> {
  await syncRoute();
}

watch(
  () => [route.name, route.params.id],
  () => {
    void syncRoute();
  },
);

watch(
  () => route.fullPath,
  () => {
    stopReadAloud();
    clearVoiceAutoplay();
  },
);

watch(
  () => chat.listsLoading.value,
  (loading) => {
    if (!loading) void syncRoute();
  },
);

onMounted(async () => {
  window.addEventListener("keydown", onGlobalKeydown);
  await chat.init();
  startRealtime({
    onOpen: (reconnected) => chat.onRealtimeOpen(reconnected),
    onFrame: (frame) => chat.applyFrame(frame),
    onRevoked,
    onDropped: () => chat.onRealtimeDropped(),
  });
  await openInitial();
});

onBeforeUnmount(() => {
  window.removeEventListener("keydown", onGlobalKeydown);
  profileController?.abort();
  stopReadAloud();
  clearVoiceAutoplay();
  stopRealtime();
});
</script>

<template>
  <AppShell>
    <template #nav>
      <div class="chat-nav">
        <header class="chat-nav__head">
          <h1 class="chat-nav__title">BrownTown</h1>

          <RouterLink v-if="signedIn && me" class="chat-nav__account" to="/settings">
            <Avatar :url="me.user.avatarUrl" :name="me.user.displayName" :size="28" />
            <span class="chat-nav__account-name">{{ me.user.displayName }}</span>
          </RouterLink>
          <RouterLink v-else-if="!error" class="chat-nav__account" to="/login">Sign in</RouterLink>
        </header>

        <p v-if="status === 'error'" class="chat-nav__error">
          {{ error ?? "Can't reach the server." }}
          <button type="button" class="button button--quiet" @click="load({ force: true })">Retry</button>
        </p>

        <ConversationList :current-id="currentSummary?.id ?? null" @open="onOpen" @new-group="groupDialog = { prefill: [] }" />

        <button type="button" class="chat-nav__search" @click="searchOpen = true">
          Search messages
          <kbd>⌘K</kbd>
        </button>

        <DirectoryPanel @message="onDirectoryMessage" @add-to-group="onAddToGroup" />
      </div>
    </template>

    <ShellBridge @ready="shell = $event" />

    <div v-if="connectionState !== 'open'" class="conn-toast" role="status">
      {{ connectionLabel }}
    </div>

    <section v-if="currentSummary !== null" class="thread" aria-labelledby="thread-title">
      <div v-if="channelBackground !== null" class="thread__bg" aria-hidden="true">
        <img class="thread__bg-image" :src="channelBackground" alt="" />
        <div class="thread__bg-scrim"></div>
      </div>

      <ConversationHeader :summary="currentSummary" @search="searchOpen = true" />

      <PollsPanel
        v-if="currentSummary.kind === 'group'"
        :conversation-id="currentSummary.id"
        :summary="currentSummary"
      />

      <p v-if="conversationError" class="thread__error" role="alert">
        {{ conversationError }}
        <button type="button" class="button button--quiet" @click="chat.openConversation(currentSummary.id)">
          Retry
        </button>
      </p>

      <p
        v-else-if="loadingConversation && (chat.messages[currentSummary.id] ?? []).length === 0"
        class="thread__status muted"
        role="status"
      >
        Loading messages…
      </p>

      <MessageList
        :conversation-id="currentSummary.id"
        :me-id="chat.meId()"
        :am-admin="chat.amAdmin()"
        :title="title"
        @open-image="onOpenImage"
        @profile="openProfile"
        @open-picker="onOpenPicker"
      />
    </section>

    <section v-else class="chat-empty" aria-labelledby="chat-empty-heading">
      <p v-if="conversationError" class="thread__error" role="alert">{{ conversationError }}</p>
      <h2 id="chat-empty-heading" class="chat-empty__title">Select a conversation</h2>
      <p class="muted">Pick a conversation or a person on the left to read and reply.</p>
      <p class="muted chat-empty__hint">Search everything with <kbd>⌘K</kbd>.</p>
    </section>

    <template v-if="currentSummary !== null" #composer>
      <Composer :summary="currentSummary" :title="title" />
    </template>

    <template #aside>
      <ConversationDetails v-if="currentSummary !== null" :summary="currentSummary" />
      <div v-else class="chat-aside">
        <p class="muted">Conversation details appear here.</p>
      </div>
    </template>
  </AppShell>

  <SearchOverlay v-if="searchOpen" @close="searchOpen = false" @jump="onSearchJump" />

  <ImageViewer
    v-if="viewer !== null"
    :items="viewer.items"
    :start-index="viewer.index"
    @close="viewer = null"
  />

  <NewGroupDialog
    v-if="groupDialog !== null"
    :initial-member-ids="groupDialog.prefill"
    @close="groupDialog = null"
    @created="onGroupCreated"
  />

  <DialogShell v-if="reactionTarget !== null" labelledby="reaction-heading" @close="reactionTarget = null">
    <div class="reaction-picker">
      <h2 id="reaction-heading" class="reaction-picker__title">Add a reaction</h2>
      <EmojiPicker @select="pickReaction" @close="reactionTarget = null" />
    </div>
  </DialogShell>

  <ChatProfileCard
    v-if="profileUser !== null"
    :user="profileUser"
    @close="profileUser = null"
    @message="onProfileMessage"
    @add-to-group="onProfileAddToGroup"
  />

  <MiniAppPanel
    v-if="activePanel !== null"
    :key="activePanel.sessionId"
    :session-id="activePanel.sessionId"
    :conversation-id="activePanel.conversationId"
    :app-id="activePanel.appId"
  />
</template>

<style scoped>
.chat-nav {
  display: flex;
  flex-direction: column;
  min-height: 100%;
}

.chat-nav__head {
  display: flex;
  gap: 12px;
  align-items: center;
  justify-content: space-between;
  padding: 16px 16px 12px;
}

.chat-nav__title {
  font-size: var(--fs-20);
}

.chat-nav__account {
  display: inline-flex;
  gap: 8px;
  align-items: center;
  max-width: 160px;
  color: var(--text);
  font-size: var(--fs-14);
  text-decoration: none;
}

.chat-nav__account:hover .chat-nav__account-name {
  text-decoration: underline;
}

.chat-nav__account-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.chat-nav__error {
  margin: 0 12px 12px;
  padding: 10px 12px;
  border: 1px solid var(--warn);
  border-radius: var(--radius-md);
  background: var(--warn-soft);
  font-size: var(--fs-13);
}

.chat-nav__search {
  display: flex;
  gap: 8px;
  align-items: center;
  justify-content: space-between;
  margin: 12px 12px 0;
  padding: 8px 12px;
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--surface-2);
  color: var(--text-2);
  font: inherit;
  font-size: var(--fs-13);
  text-align: left;
  cursor: pointer;
}

.chat-nav__search:hover {
  color: var(--text);
}

.chat-nav__search kbd {
  padding: 1px 5px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-sm);
  background: var(--surface-1);
  font-size: var(--fs-11);
  color: var(--text-2);
}

.conn-toast {
  position: fixed;
  bottom: calc(96px + env(safe-area-inset-bottom));
  left: 50%;
  z-index: 45;
  padding: 6px 14px;
  border: 1px solid var(--warn);
  border-radius: var(--radius-pill);
  background: var(--warn-soft);
  color: var(--text);
  font-size: var(--fs-12);
  font-weight: var(--fw-600);
  box-shadow: var(--shadow-modal);
  transform: translateX(-50%);
  pointer-events: none;
}

.thread {
  position: relative;
  display: flex;
  flex-direction: column;
  min-height: 100%;
  isolation: isolate;
}

.thread__bg {
  position: absolute;
  inset: 0;
  z-index: -1;
  overflow: hidden;
  pointer-events: none;
}

.thread__bg-image {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.thread__bg-scrim {
  position: absolute;
  inset: 0;
  /* Palette-aware veil: keeps text/bubbles legible over any background in every theme. */
  background: color-mix(in srgb, var(--surface-1) 86%, transparent);
}

.thread__error {
  display: flex;
  gap: 8px;
  align-items: center;
  margin: 12px;
  padding: 10px 12px;
  border: 1px solid var(--err);
  border-radius: var(--radius-md);
  background: var(--err-soft);
  font-size: var(--fs-13);
}

.thread__status {
  padding: 16px;
  font-size: var(--fs-13);
}

.chat-empty {
  display: flex;
  flex-direction: column;
  flex: 1;
  gap: 8px;
  align-items: center;
  justify-content: center;
  min-height: 100%;
  padding: 48px 24px;
  text-align: center;
}

.chat-empty__title {
  font-size: var(--fs-20);
}

.chat-empty__hint {
  font-size: var(--fs-13);
}

.chat-empty kbd {
  padding: 1px 6px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-sm);
  background: var(--surface-1);
  font-size: var(--fs-12);
}

.chat-aside {
  padding: 16px;
}

.reaction-picker {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 16px;
}

.reaction-picker__title {
  font-size: var(--fs-16);
}

.reaction-picker :deep(.emoji-picker) {
  border: 0;
  box-shadow: none;
  padding: 0;
  max-height: 360px;
}

@media (max-width: 899.98px) {
  .conn-toast {
    bottom: calc(88px + env(safe-area-inset-bottom));
    max-width: calc(100vw - 32px);
    text-align: center;
  }
}
</style>
