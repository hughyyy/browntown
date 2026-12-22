<script setup lang="ts">
/**
 * The mini-app session panel (`docs/09-miniapps.md` §5/§6/§14).
 *
 * Any member may open it; the iframe is sandboxed with `allow-scripts` only
 * (opaque origin: no host cookies, DOM or storage) and talks to the host
 * through `MiniAppBridgeHost`. Spectators see the app read-only and can Join
 * from the header while the session is open and has room. Host-side controls
 * disappear once the session ends.
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import type { GameSessionView, MiniAppView } from "../../shared/types";
import DialogShell from "../chat/DialogShell.vue";
import Icon from "../chat/Icon.vue";
import { useChat } from "../chat/store";
import { useSession } from "../session";
import { useTheme } from "../theme/useTheme";
import { announce } from "../ui/status";
import { getMiniAppSession } from "./api";
import { MiniAppBridgeHost } from "./bridge-host";
import {
  appsByConversation,
  appsError,
  closeActivePanel,
  ensureApps,
  joinSession,
  subscribeSessionChanged,
} from "./store";
import { miniAppEntryUrl, miniAppIconUrl } from "./urls";

const props = defineProps<{
  sessionId: number;
  conversationId: number;
  appId: string;
}>();

const chat = useChat();
const sessionStore = useSession();
const theme = useTheme();

const session = ref<GameSessionView | null>(null);
const loadingSession = ref(true);
const sessionError = ref<string | null>(null);
const joining = ref(false);
const joinError = ref<string | null>(null);
const frame = ref<HTMLIFrameElement | null>(null);

let host: MiniAppBridgeHost | null = null;
let unsubscribeSession: (() => void) | null = null;

const apps = computed<MiniAppView[]>(
  () => appsByConversation[props.conversationId] ?? [],
);
const app = computed<MiniAppView | undefined>(() =>
  apps.value.find((candidate) => candidate.id === props.appId),
);
const appsLoaded = computed(
  () => appsByConversation[props.conversationId] !== undefined,
);
const appError = computed(
  () => appsError[props.conversationId] ?? null,
);
const ready = computed(() => app.value !== undefined && session.value !== null);
const entrySrc = computed<string | null>(() => {
  const current = app.value;
  return current === undefined ? null : miniAppEntryUrl(current, props.sessionId);
});
const iconUrl = computed<string | null>(() =>
  app.value === undefined ? null : miniAppIconUrl(app.value),
);

const viewerId = computed(() => sessionStore.me.value?.user.id ?? 0);
const isPlayer = computed(
  () => session.value?.players.some((player) => player.userId === viewerId.value) ?? false,
);
const maxPlayers = computed(() => app.value?.players.max ?? 0);
const playerLabel = computed(() => {
  const count = session.value?.players.length ?? 0;
  return maxPlayers.value > 0 ? `${count}/${maxPlayers.value}` : String(count);
});
const statusLabel = computed(() => {
  switch (session.value?.status) {
    case "open":
      return "Open";
    case "settled":
      return "Settled";
    case "cancelled":
      return "Cancelled";
    case "abandoned":
      return "Abandoned";
    default:
      return "";
  }
});
const ended = computed(
  () => session.value !== null && session.value.status !== "open",
);
const canJoin = computed(
  () =>
    session.value?.status === "open" &&
    !isPlayer.value &&
    maxPlayers.value > 0 &&
    session.value.players.length < maxPlayers.value,
);

function errorMessage(cause: unknown, fallback: string): string {
  if (cause instanceof Error && cause.message !== "") return cause.message;
  return fallback;
}

async function loadSession(): Promise<void> {
  loadingSession.value = true;
  sessionError.value = null;
  try {
    session.value = await getMiniAppSession(props.sessionId);
  } catch (cause) {
    sessionError.value = errorMessage(cause, "The session couldn't load.");
  } finally {
    loadingSession.value = false;
  }
}

async function loadApps(force = false): Promise<void> {
  try {
    await ensureApps(props.conversationId, force);
  } catch {
    // appsError carries the message for the panel.
  }
}

function mountHost(): void {
  if (
    host !== null ||
    frame.value === null ||
    app.value === undefined ||
    session.value === null
  ) {
    return;
  }
  host = new MiniAppBridgeHost({
    iframe: frame.value,
    sessionId: props.sessionId,
    appId: props.appId,
    conversationId: props.conversationId,
    permissions: app.value.permissions,
    initialSession: session.value,
    onSession: (next) => {
      session.value = next;
    },
    onClose: () => {
      closeActivePanel();
    },
  });
}

function disposeHost(): void {
  if (host === null) return;
  host.dispose();
  host = null;
}

function onIframeLoad(): void {
  mountHost();
  host?.sendReady();
}

async function onJoin(): Promise<void> {
  if (joining.value) return;
  joining.value = true;
  joinError.value = null;
  try {
    const updated = await joinSession(props.sessionId);
    session.value = updated;
    host?.applySession(updated);
    announce("You joined the mini-app session.");
  } catch (cause) {
    joinError.value = errorMessage(cause, "Couldn't join the session.");
    announce(joinError.value);
  } finally {
    joining.value = false;
  }
}

watch(
  [frame, ready],
  () => {
    if (!ready.value || frame.value === null) {
      disposeHost();
      return;
    }
    mountHost();
  },
  { flush: "post" },
);

watch(
  () => [theme.themeName.value, theme.isDark.value] as const,
  () => {
    host?.notifyThemeChanged();
  },
);

const memberSignature = computed(() => {
  const summary = chat.conversationOf(props.conversationId);
  if (summary === undefined) return "";
  return summary.members
    .map((member) => `${member.id}:${member.displayName}:${member.avatarUrl ?? ""}`)
    .join("|");
});

watch(memberSignature, () => {
  void host?.notifyMembersChanged();
});

onMounted(() => {
  void loadApps();
  void loadSession();
  unsubscribeSession = subscribeSessionChanged(props.sessionId, () => {
    void host?.refreshFromEvent();
  });
});

onBeforeUnmount(() => {
  unsubscribeSession?.();
  unsubscribeSession = null;
  disposeHost();
});
</script>

<template>
  <DialogShell :labelledby="`miniapp-session-title-${sessionId}`" @close="closeActivePanel">
    <div class="miniapp-panel">
      <header class="miniapp-panel__head">
        <div class="miniapp-panel__identity">
          <span class="miniapp-panel__icon" aria-hidden="true">
            <img v-if="iconUrl" :src="iconUrl" alt="" />
            <Icon v-else name="apps" :size="20" />
          </span>
          <div class="miniapp-panel__titles">
            <h2 :id="`miniapp-session-title-${sessionId}`" class="miniapp-panel__title">
              {{ app?.name ?? appId }}
            </h2>
            <p v-if="session" class="miniapp-panel__meta">
              <span>{{ statusLabel }}</span>
              <span aria-hidden="true">·</span>
              <span>Players {{ playerLabel }}</span>
              <span aria-hidden="true">·</span>
              <span>Pot {{ session.pot }}</span>
              <template v-if="!isPlayer && session.status === 'open'">
                <span aria-hidden="true">·</span>
                <span>Watching</span>
              </template>
            </p>
          </div>
        </div>

        <div class="miniapp-panel__actions">
          <button
            v-if="canJoin"
            type="button"
            class="button button--primary miniapp-panel__join"
            :disabled="joining"
            @click="onJoin"
          >
            {{ joining ? "Joining…" : "Join" }}
          </button>
          <button
            type="button"
            class="miniapp-panel__close"
            aria-label="Close mini-app"
            title="Close"
            @click="closeActivePanel"
          >
            <Icon name="close" :size="18" />
          </button>
        </div>
      </header>

      <p v-if="joinError" class="miniapp-panel__error" role="alert">{{ joinError }}</p>
      <p v-if="ended" class="miniapp-panel__ended" role="status">
        This session is {{ statusLabel.toLowerCase() }}. Controls are disabled.
      </p>

      <div class="miniapp-panel__body">
        <p v-if="sessionError" class="miniapp-panel__state miniapp-panel__state--error" role="alert">
          {{ sessionError }}
          <button type="button" class="button button--quiet" @click="loadSession">Retry</button>
        </p>
        <p v-else-if="loadingSession" class="miniapp-panel__state" role="status">
          Loading session…
        </p>
        <p v-else-if="appError" class="miniapp-panel__state miniapp-panel__state--error" role="alert">
          {{ appError }}
          <button type="button" class="button button--quiet" @click="loadApps(true)">Retry</button>
        </p>
        <p v-else-if="!app && appsLoaded" class="miniapp-panel__state" role="status">
          This mini-app isn't available in this conversation.
        </p>
        <p v-else-if="!app" class="miniapp-panel__state" role="status">
          Loading mini-app…
        </p>
        <div v-else-if="entrySrc" class="miniapp-panel__frame-wrap">
          <iframe
            ref="frame"
            class="miniapp-panel__frame"
            :src="entrySrc"
            :title="`${app?.name ?? appId} session`"
            sandbox="allow-scripts"
            referrerpolicy="no-referrer"
            @load="onIframeLoad"
          ></iframe>
        </div>
      </div>
    </div>
  </DialogShell>
</template>

<style scoped>
.miniapp-panel {
  display: flex;
  flex-direction: column;
  width: min(920px, calc(100vw - 32px));
  height: min(760px, calc(100dvh - 56px));
  min-height: 300px;
  max-width: none;
  max-height: none;
  overflow: hidden;
  color: var(--text);
}

.miniapp-panel__head {
  display: flex;
  flex: none;
  gap: 12px;
  align-items: center;
  justify-content: space-between;
  padding: 12px 12px 12px 16px;
  border-bottom: 1px solid var(--line);
  background: var(--surface-1);
}

.miniapp-panel__identity {
  display: flex;
  gap: 10px;
  align-items: center;
  min-width: 0;
}

.miniapp-panel__icon {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--surface-2);
  color: var(--text-2);
  overflow: hidden;
}

.miniapp-panel__icon img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.miniapp-panel__titles {
  min-width: 0;
}

.miniapp-panel__title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--fs-16);
}

.miniapp-panel__meta {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 6px;
  align-items: center;
  margin: 2px 0 0;
  font-size: var(--fs-12);
  color: var(--text-2);
  font-variant-numeric: tabular-nums;
}

.miniapp-panel__actions {
  display: flex;
  flex: none;
  gap: 6px;
  align-items: center;
}

.miniapp-panel__join {
  min-height: 34px;
  padding: 6px 12px;
}

.miniapp-panel__close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  border: 1px solid transparent;
  border-radius: var(--radius-pill);
  background: transparent;
  color: var(--text-2);
  cursor: pointer;
}

.miniapp-panel__close:hover {
  background: var(--surface-2);
  color: var(--text);
}

.miniapp-panel__error {
  margin: 0;
  padding: 8px 16px;
  border-bottom: 1px solid var(--err);
  background: var(--err-soft);
  font-size: var(--fs-13);
}

.miniapp-panel__ended {
  flex: none;
  margin: 0;
  padding: 8px 16px;
  border-bottom: 1px solid var(--line);
  background: var(--surface-2);
  color: var(--text-2);
  font-size: var(--fs-13);
}

.miniapp-panel__body {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
  background: var(--surface-1);
}

.miniapp-panel__state {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
  margin: 0;
  padding: 16px;
  color: var(--text-2);
  font-size: var(--fs-13);
}

.miniapp-panel__state--error {
  color: var(--text);
}

.miniapp-panel__frame-wrap {
  display: flex;
  flex: 1;
  min-height: 0;
}

.miniapp-panel__frame {
  display: block;
  flex: 1;
  width: 100%;
  height: 100%;
  border: 0;
  background: var(--surface-1);
}

@media (max-width: 480px) {
  .miniapp-panel {
    width: calc(100vw - 32px);
    height: calc(100dvh - 56px);
    min-height: 260px;
  }

  .miniapp-panel__head {
    padding: 10px 8px 10px 12px;
  }

  .miniapp-panel__icon {
    width: 30px;
    height: 30px;
  }

  .miniapp-panel__join {
    min-height: 32px;
    padding: 5px 10px;
  }

  .miniapp-panel__close {
    width: 32px;
    height: 32px;
  }
}
</style>
