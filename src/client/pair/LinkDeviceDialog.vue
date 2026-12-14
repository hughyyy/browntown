<script setup lang="ts">
/**
 * Owner side of QR pairing (`D-35`, `FR-41`): mint a two-minute code, show it as
 * a QR, poll for the requesting device, approve or deny.
 *
 * Closing stops the screen and the polling only — the code stays valid on the
 * server until it expires or is decided. Approving refreshes the shared session
 * list so the new device appears under Sessions immediately.
 */
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { renderSVG } from "uqr";
import { ApiError, isAbortError } from "../api";
import { useSessionList } from "../pages/settings/sessions";
import { absoluteTime, relativeTime } from "../ui/format";
import { announce } from "../ui/status";
import {
  decidePairing,
  mintPairing,
  ownerPairing,
  type PairingOffer,
  type PairingView,
} from "./pairing";

const POLL_MS = 2000;

const emit = defineEmits<{ close: [message: string | null] }>();
const sessions = useSessionList();

const dialog = ref<HTMLDialogElement | null>(null);
const offer = ref<PairingOffer | null>(null);
const request = ref<PairingView | null>(null);
const error = ref<string | null>(null);
const busy = ref<"mint" | "approve" | "deny" | null>("mint");
const linked = ref(false);
const now = ref(Date.now());

let pollTimer = 0;
let tickTimer = 0;
let controller: AbortController | null = null;
let closingMessage: string | null = null;
let closed = false;
let announcedLabel: string | null = null;

const secondsLeft = computed(() =>
  offer.value === null ? 0 : Math.max(0, Math.ceil((offer.value.expiresAt - now.value) / 1000)),
);

const countdown = computed(
  () => `${Math.floor(secondsLeft.value / 60)}:${String(secondsLeft.value % 60).padStart(2, "0")}`,
);

const qr = computed(() =>
  offer.value === null
    ? ""
    : renderSVG(offer.value.url, {
        pixelSize: 6,
        border: 2,
        whiteColor: "#ffffff",
        blackColor: "#111111",
      }),
);

function stopTimers(): void {
  clearTimeout(pollTimer);
  clearInterval(tickTimer);
  controller?.abort();
}

function closeWith(message: string | null): void {
  if (closed) return;
  closingMessage = message;
  dialog.value?.close();
}

function onClose(): void {
  closed = true;
  stopTimers();
  // A claim may land after the dialog closed; keep the list honest.
  if (linked.value) void sessions.refresh();
  if (closingMessage !== null) announce(closingMessage);
  emit("close", closingMessage);
}

async function poll(): Promise<void> {
  if (closed || offer.value === null || linked.value) return;
  if (secondsLeft.value === 0) {
    closeWith("This code expired before a device was approved. Generate a new one.");
    return;
  }

  controller?.abort();
  const own = new AbortController();
  controller = own;
  try {
    const next = await ownerPairing(offer.value.code, own.signal);
    if (closed) return;
    request.value = next;
    error.value = null;

    if (next.deviceLabel !== null && next.deviceLabel !== announcedLabel) {
      announcedLabel = next.deviceLabel;
      announce(`${next.deviceLabel} wants to link. Approve or deny it.`);
    }
    if (next.status === "claimed") {
      // The device has taken its session: the list can finally show it.
      linked.value = true;
      stopTimers();
      await sessions.refresh();
      return;
    }
    if (next.status === "approved") {
      // Approved here (or already was); keep watching for the claim.
      linked.value = true;
      pollTimer = window.setTimeout(() => void poll(), POLL_MS);
      return;
    }
    if (next.status === "denied") {
      closeWith("Request denied. The device was not linked.");
      return;
    }
    if (next.status === "expired") {
      closeWith("This code expired. Generate a new one.");
      return;
    }
    pollTimer = window.setTimeout(() => void poll(), POLL_MS);
  } catch (cause) {
    if (isAbortError(cause) || closed) return;
    if (cause instanceof ApiError && (cause.status === 404 || cause.status === 410)) {
      closeWith("This code is no longer valid. Generate a new one.");
      return;
    }
    error.value = cause instanceof Error ? cause.message : "The request could not be checked.";
    pollTimer = window.setTimeout(() => void poll(), POLL_MS);
  }
}

async function decide(decision: "approve" | "deny"): Promise<void> {
  if (offer.value === null) return;
  busy.value = decision;
  error.value = null;
  try {
    const status = await decidePairing(offer.value.code, decision);
    if (decision === "approve" && status === "approved") {
      linked.value = true;
      await sessions.refresh();
      announce("Device linked. It can now sign in.");
      // The session exists only once the device claims, so keep watching.
      pollTimer = window.setTimeout(() => void poll(), POLL_MS);
    } else if (decision === "deny") {
      closeWith("Request denied. The device was not linked.");
    } else {
      error.value = "The server did not confirm the approval. Try again.";
    }
  } catch (cause) {
    error.value = cause instanceof ApiError ? cause.message : "The decision could not be saved.";
  } finally {
    busy.value = null;
  }
}

onMounted(async () => {
  dialog.value?.showModal();
  // Focus the dialog itself, not the Close button: the QR is the content.
  dialog.value?.focus();
  try {
    offer.value = await mintPairing();
    now.value = Date.now();
    busy.value = null;
    tickTimer = window.setInterval(() => {
      now.value = Date.now();
      if (secondsLeft.value === 0) closeWith("This code expired. Generate a new one.");
    }, 1000);
    pollTimer = window.setTimeout(() => void poll(), 0);
  } catch (cause) {
    busy.value = null;
    error.value =
      cause instanceof ApiError ? cause.message : "A pairing code could not be created.";
  }
});

onBeforeUnmount(() => {
  closed = true;
  stopTimers();
});
</script>

<template>
  <dialog
    ref="dialog"
    class="pair-dialog"
    aria-labelledby="pair-dialog-title"
    tabindex="-1"
    @close="onClose"
  >
    <div class="pair-dialog__body">
      <header class="pair-dialog__head">
        <h2 id="pair-dialog-title" class="pair-dialog__title">Link a device</h2>
        <button type="button" class="button button--quiet" @click="closeWith(null)">Close</button>
      </header>

      <p v-if="error" class="form__error" role="alert">{{ error }}</p>

      <template v-if="linked">
        <p class="pair-dialog__linked" role="status">Linked, it can now sign in.</p>
        <p class="muted">
          It is listed under Sessions and can be revoked like any other device.
        </p>
        <button type="button" class="button button--primary" @click="closeWith(null)">Done</button>
      </template>

      <p v-else-if="offer === null" class="muted" role="status">
        {{ busy === "mint" ? "Creating a code…" : "No code yet." }}
      </p>

      <template v-else>
        <div
          class="pair-dialog__qr"
          role="img"
          aria-label="QR code that links the new device"
          v-html="qr"
        ></div>

        <p class="pair-dialog__countdown">
          Code expires in <strong>{{ countdown }}</strong>
        </p>
        <p class="muted pair-dialog__hint">
          Scan this with the new device, or open <code>{{ offer.url }}</code> on it.
        </p>

        <div
          v-if="request !== null && request.status === 'pending' && request.deviceLabel !== null"
          class="pair-dialog__request"
        >
          <h3 class="pair-dialog__request-title">{{ request.deviceLabel }} wants to link</h3>
          <p class="muted pair-dialog__request-meta">
            <span v-if="request.ipMasked !== null">from {{ request.ipMasked }}</span>
            <span v-if="request.requestedAt !== null" :title="absoluteTime(request.requestedAt)">
              · {{ relativeTime(request.requestedAt) }}
            </span>
          </p>
          <div class="pair-dialog__actions">
            <button
              type="button"
              class="button button--primary"
              :disabled="busy !== null"
              @click="decide('approve')"
            >
              {{ busy === "approve" ? "Approving…" : "Approve" }}
            </button>
            <button
              type="button"
              class="button button--danger"
              :disabled="busy !== null"
              @click="decide('deny')"
            >
              {{ busy === "deny" ? "Denying…" : "Deny" }}
            </button>
          </div>
        </div>

        <p v-else class="muted pair-dialog__waiting" role="status">
          Waiting for the new device to open the code…
        </p>

        <p class="muted pair-dialog__footnote">
          Closing this stops the screen only; the code stays valid until it expires.
        </p>
      </template>
    </div>
  </dialog>
</template>

<style scoped>
.pair-dialog {
  width: min(420px, calc(100vw - 32px));
  padding: 0;
  border: 1px solid var(--line);
  border-radius: var(--radius-xl);
  background: var(--surface-1);
  color: var(--text);
  box-shadow: var(--shadow-modal);
}

.pair-dialog::backdrop {
  background: var(--overlay);
}

.pair-dialog__body {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 20px 22px 22px;
}

.pair-dialog__head {
  display: flex;
  gap: 12px;
  align-items: center;
  justify-content: space-between;
}

.pair-dialog__title {
  font-size: var(--fs-20);
}

/* The QR needs a light quiet zone in every theme. */
.pair-dialog__qr {
  align-self: center;
  padding: 12px;
  border-radius: var(--radius-md);
  background: #ffffff;
  line-height: 0;
}

.pair-dialog__qr :deep(svg) {
  width: 200px;
  height: 200px;
}

.pair-dialog__countdown {
  margin: 0;
  text-align: center;
  font-size: var(--fs-14);
  font-variant-numeric: tabular-nums;
}

.pair-dialog__hint {
  margin: 0;
  font-size: var(--fs-13);
  overflow-wrap: anywhere;
}

.pair-dialog__hint code {
  font-family: var(--font-mono);
  font-size: var(--fs-12);
}

.pair-dialog__request {
  padding: 12px 14px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-lg);
  background: var(--surface-2);
}

.pair-dialog__request-title {
  margin: 0 0 4px;
  font-size: var(--fs-16);
}

.pair-dialog__request-meta {
  margin: 0 0 10px;
  font-size: var(--fs-13);
}

.pair-dialog__actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.pair-dialog__waiting {
  margin: 0;
  font-size: var(--fs-14);
}

.pair-dialog__linked {
  margin: 0;
  padding: 12px 14px;
  border: 1px solid var(--ok);
  border-radius: var(--radius-md);
  background: var(--ok-soft);
}

.pair-dialog__footnote {
  margin: 4px 0 0;
  font-size: var(--fs-12);
}
</style>
