<script setup lang="ts">
/**
 * "Live now" strip above the composer (`docs/09-miniapps.md` §14.1/§14.4).
 *
 * Lists the open mini-app sessions of the conversation with the app name/icon,
 * player count, pot, Join (when the viewer can still join) and Open. The store
 * refreshes it on conversation change, WS `miniapp.session.updated` frames and
 * after own actions.
 */
import { computed, ref, watch } from "vue";
import type { GameSessionView, MiniAppView } from "../../shared/types";
import Icon from "../chat/Icon.vue";
import { useSession } from "../session";
import { announce } from "../ui/status";
import {
  appsByConversation,
  joinSession,
  loadConversationMiniApps,
  openSessionPanel,
  sessionsByConversation,
} from "./store";
import { miniAppIconUrl } from "./urls";

const props = defineProps<{ conversationId: number }>();

const sessionStore = useSession();
const joiningId = ref<number | null>(null);

const apps = computed<MiniAppView[]>(
  () => appsByConversation[props.conversationId] ?? [],
);
const sessions = computed<GameSessionView[]>(() =>
  (sessionsByConversation[props.conversationId] ?? []).filter(
    (session) => session.status === "open",
  ),
);
const viewerId = computed(() => sessionStore.me.value?.user.id ?? 0);

function appOf(session: GameSessionView): MiniAppView | undefined {
  return apps.value.find((candidate) => candidate.id === session.appId);
}

function nameOf(session: GameSessionView): string {
  return appOf(session)?.name ?? session.appId;
}

function iconOf(session: GameSessionView): string | null {
  const app = appOf(session);
  return app === undefined ? null : miniAppIconUrl(app);
}

function playerLabel(session: GameSessionView): string {
  const max = appOf(session)?.players.max;
  return max === undefined
    ? String(session.players.length)
    : `${session.players.length}/${max}`;
}

function isPlayer(session: GameSessionView): boolean {
  return session.players.some((player) => player.userId === viewerId.value);
}

function canJoin(session: GameSessionView): boolean {
  const max = appOf(session)?.players.max;
  return (
    session.status === "open" &&
    !isPlayer(session) &&
    max !== undefined &&
    session.players.length < max
  );
}

function onOpen(session: GameSessionView): void {
  openSessionPanel(session.id, session.conversationId, session.appId);
}

async function onJoin(session: GameSessionView): Promise<void> {
  if (joiningId.value !== null) return;
  joiningId.value = session.id;
  try {
    await joinSession(session.id);
    announce(`Joined ${nameOf(session)}.`);
  } catch (cause) {
    announce(
      cause instanceof Error && cause.message !== ""
        ? cause.message
        : "Couldn't join the session.",
    );
  } finally {
    joiningId.value = null;
  }
}

watch(
  () => props.conversationId,
  (conversationId) => {
    void loadConversationMiniApps(conversationId, true);
  },
  { immediate: true },
);
</script>

<template>
  <div v-if="sessions.length > 0" class="live-apps" role="region" aria-label="Live mini-app sessions">
    <span class="live-apps__label">Live now</span>
    <ul class="live-apps__list">
      <li v-for="session in sessions" :key="session.id" class="live-apps__item">
        <span class="live-apps__identity">
          <span class="live-apps__icon" aria-hidden="true">
            <img v-if="iconOf(session) !== null" :src="iconOf(session) ?? undefined" alt="" />
            <Icon v-else name="apps" :size="16" />
          </span>
          <span class="live-apps__text">
            <span class="live-apps__name">{{ nameOf(session) }}</span>
            <span class="live-apps__stats">
              {{ playerLabel(session) }} players · pot {{ session.pot }}
            </span>
          </span>
        </span>
        <span class="live-apps__actions">
          <button
            v-if="canJoin(session)"
            type="button"
            class="live-apps__button live-apps__button--join"
            :disabled="joiningId !== null"
            @click="onJoin(session)"
          >
            {{ joiningId === session.id ? "Joining…" : "Join" }}
          </button>
          <button
            type="button"
            class="live-apps__button"
            @click="onOpen(session)"
          >
            Open
          </button>
        </span>
      </li>
    </ul>
  </div>
</template>

<style scoped>
.live-apps {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
  min-width: 0;
  margin-bottom: 6px;
}

.live-apps__label {
  flex: none;
  font-size: var(--fs-11);
  font-weight: var(--fw-600);
  color: var(--text-2);
  letter-spacing: 0.04em;
  text-transform: uppercase;
}

.live-apps__list {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
  margin: 0;
  padding: 0;
  list-style: none;
}

.live-apps__item {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
  min-width: 0;
  padding: 4px 6px;
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--surface-1);
  font-size: var(--fs-12);
}

.live-apps__identity {
  display: flex;
  gap: 6px;
  align-items: center;
  min-width: 0;
}

.live-apps__icon {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  background: var(--surface-2);
  color: var(--text-2);
  overflow: hidden;
}

.live-apps__icon img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.live-apps__text {
  display: flex;
  flex-direction: column;
  min-width: 0;
  line-height: 1.25;
}

.live-apps__name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 160px;
  color: var(--text);
  font-weight: var(--fw-600);
}

.live-apps__stats {
  color: var(--text-2);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.live-apps__actions {
  display: inline-flex;
  flex: none;
  gap: 4px;
  align-items: center;
}

.live-apps__button {
  min-height: 26px;
  padding: 2px 8px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-pill);
  background: var(--surface-2);
  color: var(--text);
  font: inherit;
  font-size: var(--fs-12);
  line-height: 1.2;
  cursor: pointer;
}

.live-apps__button:hover:not(:disabled) {
  background: var(--surface-3);
}

.live-apps__button:disabled {
  border-color: var(--text-3);
  background: transparent;
  color: var(--text-2);
  cursor: not-allowed;
}

.live-apps__button--join {
  border-color: var(--accent-strong);
  background: var(--accent-strong);
  color: var(--accent-ink);
}

.live-apps__button--join:hover:not(:disabled) {
  border-color: var(--accent);
  background: var(--accent-strong);
  box-shadow: var(--shadow-raised);
}

@media (max-width: 480px) {
  .live-apps__name {
    max-width: 120px;
  }
}
</style>
