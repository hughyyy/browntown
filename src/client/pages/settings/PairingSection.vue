<script setup lang="ts">
/**
 * Settings → Link a device (`D-35`, `FR-41`): the entry point that opens the QR
 * dialog. The outcome of the last attempt stays on screen after the dialog
 * closes, because a deny or an expiry must not vanish silently.
 */
import { ref } from "vue";
import { useSession } from "../../session";
import LinkDeviceDialog from "../../pair/LinkDeviceDialog.vue";
import { announce } from "../../ui/status";

const { signedIn } = useSession();

const open = ref(false);
const message = ref<string | null>(null);

function start(): void {
  message.value = null;
  open.value = true;
}

function onClose(next: string | null): void {
  open.value = false;
  message.value = next;
  if (next !== null) announce(next);
}
</script>

<template>
  <section id="pairing" class="section" aria-labelledby="pairing-heading">
    <h2 id="pairing-heading" class="section__heading">Link a device</h2>
    <p class="muted section__lede">
      Show a QR code here, then scan it with the new phone or computer. The code lasts two minutes
      and works once; the new device gets its own session, listed below and revocable like any
      other.
    </p>

    <p v-if="!signedIn" class="section__notice muted">
      Sign in to link a device. <RouterLink to="/login">Sign in</RouterLink>
    </p>

    <template v-else>
      <button type="button" class="button button--primary" @click="start">
        Link a device
      </button>
      <p v-if="message !== null" class="pairing-status" role="status">{{ message }}</p>
    </template>

    <LinkDeviceDialog v-if="open" @close="onClose" />
  </section>
</template>

<style scoped>
.pairing-status {
  margin: 12px 0 0;
  padding: 10px 12px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-md);
  background: var(--surface-2);
  font-size: var(--fs-14);
}
</style>
