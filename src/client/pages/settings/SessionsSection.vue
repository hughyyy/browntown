<script setup lang="ts">
/**
 * Sessions (`FR-39`, `D-23`): every signed-in device with its last-used time,
 * the current one marked, per-session revoke, and "sign out everywhere".
 * `GET /api/sessions`, `DELETE /api/sessions/:id`, `POST /api/auth/logout`.
 */
import { onMounted, ref } from "vue";
import { useRouter } from "vue-router";
import type { SessionInfo } from "../../../shared/types";
import { ApiError, request } from "../../api";
import { useSession } from "../../session";
import { absoluteTime, relativeTime } from "../../ui/format";
import { announce } from "../../ui/status";

const router = useRouter();
const { signedIn, signOut } = useSession();

const sessions = ref<SessionInfo[]>([]);
const loading = ref(false);
const error = ref<string | null>(null);
const busyId = ref<number | null>(null);
const signingOut = ref(false);

async function loadSessions(): Promise<void> {
  if (!signedIn.value) return;
  loading.value = true;
  error.value = null;
  try {
    const payload = await request<{ sessions: SessionInfo[] }>("/api/sessions");
    sessions.value = payload.sessions;
  } catch (cause) {
    sessions.value = [];
    error.value =
      cause instanceof ApiError ? cause.message : "Your sessions could not be loaded.";
  } finally {
    loading.value = false;
  }
}

onMounted(loadSessions);

async function revoke(session: SessionInfo): Promise<void> {
  busyId.value = session.id;
  error.value = null;
  try {
    await request<unknown>(`/api/sessions/${session.id}`, { method: "DELETE" });
    announce(session.current ? "Signed out on this device." : `Revoked ${session.device ?? "the session"}.`);
    if (session.current) {
      await signOut().catch(() => undefined);
      await router.replace({ name: "login" });
      return;
    }
    await loadSessions();
  } catch (cause) {
    error.value = cause instanceof ApiError ? cause.message : "The session could not be revoked.";
  } finally {
    busyId.value = null;
  }
}

async function signOutEverywhere(): Promise<void> {
  signingOut.value = true;
  error.value = null;
  try {
    for (const session of sessions.value) {
      await request<unknown>(`/api/sessions/${session.id}`, {
        method: "DELETE",
        allowUnauthorized: true,
      });
    }
    await signOut().catch(() => undefined);
    announce("Signed out on every device.");
    await router.replace({ name: "login" });
  } catch (cause) {
    error.value = cause instanceof ApiError ? cause.message : "Not every session could be revoked.";
  } finally {
    signingOut.value = false;
  }
}
</script>

<template>
  <section id="sessions" class="section" aria-labelledby="sessions-heading">
    <h2 id="sessions-heading" class="section__heading">Sessions</h2>
    <p class="muted section__lede">
      Every device signed in to your account. Revoking one drops its connection immediately.
    </p>

    <p v-if="!signedIn" class="section__notice muted">
      Sign in to see your sessions. <RouterLink to="/login">Sign in</RouterLink>
    </p>

    <template v-else>
      <p v-if="error" class="form__error" role="alert">{{ error }}</p>
      <p v-if="loading" class="muted" role="status">Loading sessions…</p>

      <ul v-else-if="sessions.length > 0" class="sessions">
        <li v-for="session in sessions" :key="session.id" class="sessions__row">
          <div class="sessions__text">
            <span class="sessions__device">
              {{ session.device ?? "Unknown device" }}
              <span v-if="session.current" class="sessions__badge">This device</span>
            </span>
            <span class="sessions__meta muted" :title="absoluteTime(session.lastUsedAt)">
              Last used {{ relativeTime(session.lastUsedAt) }} · signed in
              {{ relativeTime(session.createdAt) }}
            </span>
          </div>
          <button
            type="button"
            class="button button--quiet"
            :disabled="busyId === session.id || signingOut"
            @click="revoke(session)"
          >
            {{ session.current ? "Sign out" : "Revoke" }}
          </button>
        </li>
      </ul>

      <p v-else-if="!error" class="muted">No other sessions.</p>

      <button
        type="button"
        class="button button--danger sessions__all"
        :disabled="signingOut"
        @click="signOutEverywhere"
      >
        {{ signingOut ? "Signing out…" : "Sign out everywhere" }}
      </button>
    </template>
  </section>
</template>

<style scoped>
.sessions {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 0 0 16px;
  padding: 0;
  list-style: none;
}

.sessions__row {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  align-items: center;
  justify-content: space-between;
  padding: 12px 14px;
  border: 1px solid var(--line);
  border-radius: var(--radius-lg);
  background: var(--surface-1);
}

.sessions__text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.sessions__device {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
  font-size: var(--fs-14);
  font-weight: var(--fw-600);
  overflow-wrap: anywhere;
}

.sessions__badge {
  padding: 1px 8px;
  border-radius: var(--radius-pill);
  background: var(--accent-soft);
  color: var(--text);
  font-size: var(--fs-12);
  font-weight: var(--fw-500);
}

.sessions__meta {
  font-size: var(--fs-13);
}

.sessions__all {
  margin-top: 8px;
}
</style>
