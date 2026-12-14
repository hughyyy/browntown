<script setup lang="ts">
/**
 * Redeem a one-time invite (`FR-1`, `D-22`): choose the immutable handle and a
 * password of at least 12 characters. Success signs in and lands on `/`.
 */
import { computed, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { ApiError, request } from "../api";
import { useSession } from "../session";
import { HANDLE_STORAGE_KEY } from "../theme/mode";
import { announce } from "../ui/status";

const MIN_PASSWORD = 12;

const route = useRoute();
const router = useRouter();
const { load } = useSession();

const handle = ref("");
const password = ref("");
const confirmation = ref("");
const submitting = ref(false);
const error = ref<string | null>(null);

const code = computed(() => String(route.params.code ?? ""));

const canSubmit = computed(() => password.value !== "" && !submitting.value);

async function submit(): Promise<void> {
  if (!canSubmit.value) return;
  error.value = null;
  if (password.value.length < MIN_PASSWORD) {
    error.value = `Choose a password of at least ${MIN_PASSWORD} characters.`;
    return;
  }
  if (password.value !== confirmation.value) {
    error.value = "The two passwords don't match.";
    return;
  }

  const normalised = handle.value.trim().replace(/^@/, "").toLowerCase();
  submitting.value = true;
  try {
    await request<unknown>(`/api/invites/${encodeURIComponent(code.value)}/accept`, {
      method: "POST",
      json: { handle: normalised, password: password.value },
      allowUnauthorized: true,
    });
    if (normalised !== "") localStorage.setItem(HANDLE_STORAGE_KEY, normalised);
    password.value = "";
    confirmation.value = "";
    announce("Account created. Welcome to BrownTown.");
    await load({ force: true });
    await router.replace("/");
  } catch (cause) {
    error.value = cause instanceof ApiError ? cause.message : "The invite could not be accepted.";
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <main id="main" class="page auth">
    <div class="card auth__card">
      <h1 class="auth__title">Join BrownTown</h1>
      <p class="muted auth__lede">
        New account: choose the handle people will use to find and mention you — you can change
        it later in Settings. Redeeming a password reset? Leave the handle empty and your existing
        one is kept.
      </p>

      <form :aria-busy="submitting" @submit.prevent="submit">
        <p v-if="error" class="form__error" role="alert">{{ error }}</p>

        <div class="field">
          <label class="field__label" for="invite-handle">Handle</label>
          <input
            id="invite-handle"
            v-model="handle"
            class="input"
            name="handle"
            type="text"
            autocomplete="username"
            autocapitalize="none"
            spellcheck="false"
            aria-describedby="invite-handle-hint"
            :disabled="submitting"
          />
          <p id="invite-handle-hint" class="field__hint">
            Lowercase letters, digits and underscores. Without the @.
          </p>
        </div>

        <div class="field">
          <label class="field__label" for="invite-password">Password</label>
          <input
            id="invite-password"
            v-model="password"
            class="input"
            name="password"
            type="password"
            autocomplete="new-password"
            aria-describedby="invite-password-hint"
            required
            :disabled="submitting"
          />
          <p id="invite-password-hint" class="field__hint">
            At least {{ MIN_PASSWORD }} characters. No other rules — a passphrase is fine.
          </p>
        </div>

        <div class="field">
          <label class="field__label" for="invite-confirmation">Password again</label>
          <input
            id="invite-confirmation"
            v-model="confirmation"
            class="input"
            name="password-confirmation"
            type="password"
            autocomplete="new-password"
            required
            :disabled="submitting"
          />
        </div>

        <button type="submit" class="button button--primary auth__submit" :disabled="!canSubmit">
          {{ submitting ? "Creating your account…" : "Create account" }}
        </button>
      </form>
    </div>
  </main>
</template>

<style scoped>
.auth {
  display: flex;
  flex-direction: column;
  justify-content: center;
  min-height: 100vh;
  min-height: 100dvh;
  max-width: 480px;
}

.auth__card {
  padding: 28px 24px;
}

.auth__title {
  margin-bottom: 8px;
}

.auth__lede {
  margin-bottom: 20px;
  font-size: var(--fs-14);
}

.auth__submit {
  width: 100%;
}
</style>
