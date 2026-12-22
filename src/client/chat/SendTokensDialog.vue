<script setup lang="ts">
/**
 * Token transfer dialog (`FR-63`): amount, confirmation step, then
 * `POST /api/tokens/transfer`. Server refusals are shown inline.
 */
import { computed, onMounted, ref } from "vue";
import type { DirectoryUser } from "../directory/types";
import { useSession } from "../session";
import { announce } from "../ui/status";
import DialogShell from "./DialogShell.vue";
import {
  balances,
  ensureBalance,
  governanceError,
  isInsufficientTokens,
  transferTokens,
} from "./governance";

const props = defineProps<{ toUser: DirectoryUser }>();

const emit = defineEmits<{ close: [] }>();

const session = useSession();
const meId = computed(() => session.me.value?.user.id ?? 0);
const myBalance = computed(() => balances[meId.value]);

const amountText = ref("");
const confirming = ref(false);
const busy = ref(false);
const error = ref<string | null>(null);
const sentAmount = ref<number | null>(null);

onMounted(() => {
  if (meId.value > 0) void ensureBalance(meId.value);
});

const amountRaw = computed(() => String(amountText.value ?? "").trim());

const amount = computed(() => {
  const trimmed = amountRaw.value;
  if (!/^\d+$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
});

function proceed(): void {
  error.value = null;
  if (amount.value === null) {
    error.value = "Enter a whole number greater than zero.";
    return;
  }
  if (myBalance.value !== undefined && amount.value > myBalance.value.balance) {
    error.value = `You only have ${myBalance.value.balance} tokens.`;
    return;
  }
  confirming.value = true;
}

function back(): void {
  confirming.value = false;
  error.value = null;
}

async function confirmSend(): Promise<void> {
  if (busy.value || amount.value === null) return;
  const value = amount.value;
  busy.value = true;
  error.value = null;
  try {
    await transferTokens(props.toUser.id, value);
    sentAmount.value = value;
    announce(`Sent ${value} tokens to ${props.toUser.displayName}.`);
  } catch (cause) {
    error.value = isInsufficientTokens(cause)
      ? "Not enough tokens to send that amount."
      : governanceError(cause, "Tokens couldn't be sent.");
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <DialogShell labelledby="send-tokens-heading" @close="emit('close')">
    <div class="tokens-dialog">
      <h2 id="send-tokens-heading" class="tokens-dialog__title">Send tokens</h2>

      <template v-if="sentAmount !== null">
        <p class="form__success" role="status">
          Sent {{ sentAmount }} {{ sentAmount === 1 ? "token" : "tokens" }} to
          {{ toUser.displayName }}.
        </p>
        <div class="tokens-dialog__actions">
          <button type="button" class="button button--primary" data-autofocus @click="emit('close')">
            Done
          </button>
        </div>
      </template>

      <template v-else-if="!confirming">
        <p class="tokens-dialog__lede">
          Send tokens to <strong>{{ toUser.displayName }}</strong>
          <span class="muted">(@{{ toUser.handle }})</span>.
        </p>
        <p class="tokens-dialog__balance">
          Your balance:
          <strong>{{ myBalance !== undefined ? myBalance.balance : "…" }}</strong>
          {{ myBalance !== undefined && myBalance.balance === 1 ? "token" : "tokens" }}
        </p>

        <p v-if="error" class="form__error" role="alert">{{ error }}</p>

        <form @submit.prevent="proceed">
          <div class="field">
            <label class="field__label" for="tokens-amount">Amount</label>
            <input
              id="tokens-amount"
              v-model="amountText"
              class="input"
              type="number"
              min="1"
              step="1"
              inputmode="numeric"
              data-autofocus
              :disabled="busy"
            />
            <p class="field__hint">Whole tokens, up to your balance. No fee.</p>
          </div>

          <div class="tokens-dialog__actions">
            <button type="button" class="button button--quiet" :disabled="busy" @click="emit('close')">
              Cancel
            </button>
            <button type="submit" class="button button--primary" :disabled="busy || amountRaw === ''">
              Review transfer
            </button>
          </div>
        </form>
      </template>

      <template v-else>
        <p class="tokens-dialog__confirm">
          Send <strong>{{ amount }}</strong> {{ amount === 1 ? "token" : "tokens" }} to
          <strong>{{ toUser.displayName }}</strong>
          <span class="muted">(@{{ toUser.handle }})</span>?
        </p>
        <p v-if="error" class="form__error" role="alert">{{ error }}</p>
        <div class="tokens-dialog__actions">
          <button type="button" class="button button--quiet" :disabled="busy" data-autofocus @click="back">
            Back
          </button>
          <button type="button" class="button button--primary" :disabled="busy" @click="confirmSend">
            {{ busy ? "Sending…" : "Confirm send" }}
          </button>
        </div>
      </template>
    </div>
  </DialogShell>
</template>

<style scoped>
.tokens-dialog {
  width: min(380px, calc(100vw - 32px));
  padding: 20px;
}

.tokens-dialog__title {
  margin-bottom: 12px;
  font-size: var(--fs-16);
}

.tokens-dialog__lede,
.tokens-dialog__confirm {
  margin: 0 0 8px;
  font-size: var(--fs-14);
}

.tokens-dialog__balance {
  margin: 0 0 14px;
  font-size: var(--fs-13);
  color: var(--text-2);
}

.tokens-dialog__actions {
  display: flex;
  gap: 8px;
  justify-content: flex-end;
}
</style>
