<script setup lang="ts">
/**
 * Sign in (`FR-2`). Handle + password, inline error, disabled while submitting.
 * The only thing remembered on this device is the handle (`HANDLE_STORAGE_KEY`).
 */
import { computed, onMounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { ApiError } from "../api";
import { useSession } from "../session";
import { HANDLE_STORAGE_KEY } from "../theme/mode";

const route = useRoute();
const router = useRouter();
const { signIn } = useSession();

const handle = ref("");
const password = ref("");
const submitting = ref(false);
const error = ref<string | null>(null);

onMounted(() => {
  const remembered = localStorage.getItem(HANDLE_STORAGE_KEY);
  if (remembered) handle.value = remembered;
});

const canSubmit = computed(
  () => handle.value.trim() !== "" && password.value !== "" && !submitting.value,
);

/** Only same-origin paths from `?next=`, so the form cannot be used as a redirector. */
function nextPath(): string {
  const next = route.query.next;
  return typeof next === "string" && next.startsWith("/") && !next.startsWith("//") ? next : "/";
}

async function submit(): Promise<void> {
  if (!canSubmit.value) return;
  submitting.value = true;
  error.value = null;
  try {
    await signIn(handle.value.trim().replace(/^@/, "").toLowerCase(), password.value);
    password.value = "";
    await router.replace(nextPath());
  } catch (cause) {
    error.value = cause instanceof ApiError ? cause.message : "Sign-in failed. Try again.";
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <main id="main" class="page auth">
    <div class="card auth__card">
      <h1 class="auth__title">Sign in</h1>
      <p class="muted auth__lede">
        BrownTown is invite-only. An admin creates the account and sends you a one-time invite
        link; you choose your handle and password there.
      </p>

      <form :aria-busy="submitting" @submit.prevent="submit">
        <p v-if="error" class="form__error" role="alert">{{ error }}</p>

        <div class="field">
          <label class="field__label" for="login-handle">Handle</label>
          <input
            id="login-handle"
            v-model="handle"
            class="input"
            name="handle"
            type="text"
            autocomplete="username"
            autocapitalize="none"
            spellcheck="false"
            required
            :disabled="submitting"
          />
          <p class="field__hint">Without the @.</p>
        </div>

        <div class="field">
          <label class="field__label" for="login-password">Password</label>
          <input
            id="login-password"
            v-model="password"
            class="input"
            name="password"
            type="password"
            autocomplete="current-password"
            required
            :disabled="submitting"
          />
        </div>

        <button type="submit" class="button button--primary auth__submit" :disabled="!canSubmit">
          {{ submitting ? "Signing in…" : "Sign in" }}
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
  max-width: 440px;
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
