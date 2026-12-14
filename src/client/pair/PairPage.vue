<script setup lang="ts">
/**
 * The new device's side of QR pairing (`D-35`, `FR-41`): open the code once,
 * keep the `deviceSecret` in memory, wait for approval on the signed-in device,
 * then claim the session and land on the chat.
 *
 * The secret is deliberately not persisted: a reload counts as a second device
 * opening the same code, which the server refuses.
 */
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { RouterLink, useRoute, useRouter } from "vue-router";
import { ApiError, isAbortError } from "../api";
import { useSession } from "../session";
import { announce } from "../ui/status";
import { parseDeviceLabel } from "./device";
import { claimPairing, openPairing, pairingStatus } from "./pairing";

const POLL_MS = 2000;

type Phase = "opening" | "waiting" | "claiming" | "denied" | "expired" | "error";

const route = useRoute();
const router = useRouter();
const { load } = useSession();

const code = computed(() => String(route.params.code ?? ""));
const deviceLabel = parseDeviceLabel(navigator.userAgent);

const phase = ref<Phase>("opening");
const reason = ref<string | null>(null);
const expiresAt = ref<number | null>(null);
const now = ref(Date.now());

let deviceSecret: string | null = null;
let pollTimer = 0;
let tickTimer = 0;
let controller: AbortController | null = null;
let closed = false;

const secondsLeft = computed(() =>
  expiresAt.value === null ? 0 : Math.max(0, Math.ceil((expiresAt.value - now.value) / 1000)),
);

const countdown = computed(
  () => `${Math.floor(secondsLeft.value / 60)}:${String(secondsLeft.value % 60).padStart(2, "0")}`,
);

function stopTimers(): void {
  clearTimeout(pollTimer);
  clearInterval(tickTimer);
  controller?.abort();
}

function finish(next: Phase, message: string): void {
  phase.value = next;
  reason.value = message;
  stopTimers();
  announce(message);
}

function schedule(delay: number = POLL_MS): void {
  if (closed) return;
  pollTimer = window.setTimeout(() => void poll(), delay);
}

async function claim(): Promise<void> {
  if (deviceSecret === null) return;
  phase.value = "claiming";
  stopTimers();
  try {
    await claimPairing(code.value, deviceSecret);
    await load({ force: true });
    announce("Device linked. Signing you in.");
    await router.replace("/");
  } catch (cause) {
    finish(
      "error",
      cause instanceof ApiError
        ? cause.message
        : "This device could not be signed in. Ask for a new code.",
    );
  }
}

async function poll(): Promise<void> {
  if (closed || phase.value !== "waiting" || deviceSecret === null) return;
  if (expiresAt.value !== null && Date.now() >= expiresAt.value) {
    finish("expired", "This pairing code expired. Ask for a new one.");
    return;
  }

  controller?.abort();
  const own = new AbortController();
  controller = own;
  try {
    const next = await pairingStatus(code.value, deviceSecret, own.signal);
    if (closed) return;
    expiresAt.value = next.expiresAt;
    if (next.status === "claimed") {
      finish("expired", "This pairing code was already used.");
      return;
    }
    if (next.status === "approved") {
      await claim();
      return;
    }
    if (next.status === "denied") {
      finish("denied", "The other device denied this request.");
      return;
    }
    if (next.status === "expired") {
      finish("expired", "This pairing code expired. Ask for a new one.");
      return;
    }
    schedule();
  } catch (cause) {
    if (isAbortError(cause) || closed) return;
    if (cause instanceof ApiError) {
      // 401: this device never opened the code; 400/404/409: the code is gone.
      finish(cause.status === 401 ? "error" : "expired", cause.message);
      return;
    }
    reason.value = cause instanceof Error ? cause.message : "The status could not be checked.";
    schedule();
  }
}

onMounted(async () => {
  if (code.value === "") {
    finish("error", "This link has no pairing code.");
    return;
  }
  try {
    const opened = await openPairing(code.value);
    if (closed) return;
    deviceSecret = opened.deviceSecret;
    expiresAt.value = opened.expiresAt;
    now.value = Date.now();
    phase.value = "waiting";
    reason.value = null;
    tickTimer = window.setInterval(() => {
      now.value = Date.now();
      if (expiresAt.value !== null && secondsLeft.value === 0) {
        finish("expired", "This pairing code expired. Ask for a new one.");
      }
    }, 1000);
    schedule(0);
  } catch (cause) {
    if (cause instanceof ApiError && (cause.status === 409 || cause.status === 410 || cause.code === "pairing_expired")) {
      finish(
        "expired",
        cause.message || "This code has already been opened on another device or has expired.",
      );
      return;
    }
    finish(
      "error",
      cause instanceof ApiError ? cause.message : "This pairing link could not be opened.",
    );
  }
});

onBeforeUnmount(() => {
  closed = true;
  stopTimers();
});
</script>

<template>
  <main id="main" class="page pair">
    <div class="card pair__card">
      <h1 class="pair__title">Link this device</h1>

      <template v-if="phase === 'opening'">
        <p class="muted" role="status">Opening the pairing link…</p>
      </template>

      <template v-else-if="phase === 'waiting'">
        <p class="pair__status" role="status">Waiting for approval on your other device.</p>
        <p class="muted pair__device">This device: <strong>{{ deviceLabel }}</strong></p>
        <p class="pair__countdown">Expires in <strong>{{ countdown }}</strong></p>
        <p class="muted pair__hint">
          Open Settings → Link a device on the device that is already signed in and approve this
          request.
        </p>
        <p v-if="reason !== null" class="form__error" role="alert">{{ reason }}</p>
      </template>

      <template v-else-if="phase === 'claiming'">
        <p class="pair__status" role="status">Approved. Signing this device in…</p>
      </template>

      <template v-else>
        <p class="form__error" role="alert">{{ reason }}</p>
        <p class="muted">You can still sign in with your handle and password.</p>
        <RouterLink class="button button--primary pair__login" to="/login">
          Sign in with a password
        </RouterLink>
      </template>
    </div>
  </main>
</template>

<style scoped>
.pair {
  display: flex;
  flex-direction: column;
  justify-content: center;
  min-height: 100vh;
  min-height: 100dvh;
  max-width: 460px;
}

.pair__card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 28px 24px;
}

.pair__title {
  margin-bottom: 4px;
}

.pair__status {
  margin: 0;
  font-size: var(--fs-16);
  font-weight: var(--fw-600);
}

.pair__device {
  margin: 0;
  font-size: var(--fs-14);
}

.pair__countdown {
  margin: 0;
  font-size: var(--fs-14);
  font-variant-numeric: tabular-nums;
}

.pair__hint {
  margin: 0;
  font-size: var(--fs-13);
}

.pair__login {
  align-self: flex-start;
}
</style>
