<script setup lang="ts">
/**
 * Handle (`FR-43`, `D-38`): the current handle, a field to change it, the
 * 48-hour cooldown when the server blocks a change, and inline taken/cooldown
 * errors. The server is authoritative; a local timestamp only remembers the
 * cooldown it reported so a reload still shows the availability.
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { ApiError } from "../../api";
import { useSession } from "../../session";
import { announce } from "../../ui/status";

const HANDLE_PATTERN = /^[a-z0-9_]{3,32}$/;
const COOLDOWN_TICK_MS = 30_000;

const { me, signedIn, changeHandle } = useSession();

const handle = ref("");
const saving = ref(false);
const error = ref<string | null>(null);
const saved = ref(false);
const cooldownUntil = ref<number | null>(null);
const now = ref(Date.now());

let initialised = false;
let timer = 0;

const cooldownActive = computed(
  () => cooldownUntil.value !== null && cooldownUntil.value > now.value,
);

const normalised = computed(() => handle.value.trim().replace(/^@/, "").toLowerCase());
const current = computed(() => me.value?.user.handle ?? "");
const valid = computed(() => HANDLE_PATTERN.test(normalised.value));
const changed = computed(() => normalised.value !== current.value);
const canSave = computed(
  () => signedIn.value && valid.value && changed.value && !saving.value && !cooldownActive.value,
);

function storageKey(userId: number): string {
  return `browntown.handle-cooldown.${userId}`;
}

function readCooldown(userId: number): void {
  try {
    const raw = localStorage.getItem(storageKey(userId));
    if (raw === null) return;
    const until = Number(raw);
    if (Number.isFinite(until) && until > Date.now()) cooldownUntil.value = until;
    else localStorage.removeItem(storageKey(userId));
  } catch {
    // A blocked localStorage only loses the remembered availability.
  }
}

function rememberCooldown(userId: number, until: number | null): void {
  cooldownUntil.value = until;
  try {
    if (until === null) localStorage.removeItem(storageKey(userId));
    else localStorage.setItem(storageKey(userId), String(until));
  } catch {
    // The in-memory value still applies for this page.
  }
}

/** `retryAfter` is whole seconds from the server; tolerate a date or epoch too. */
function cooldownFromRetryAfter(value: number | string | null): number | null {
  if (value === null) return null;
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
    const seconds = Number(value);
    if (!Number.isFinite(seconds)) return null;
    return cooldownFromRetryAfter(seconds);
  }
  if (value > 1e12) return value;
  if (value > 1e9) return value * 1000;
  return Date.now() + value * 1000;
}

function formatAvailability(until: number): string {
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(until);
}

function syncFromMe(): void {
  const user = me.value?.user;
  if (user === undefined) return;
  if (!initialised) {
    initialised = true;
    handle.value = user.handle;
    readCooldown(user.id);
  }
}

watch(me, syncFromMe, { immediate: true });

async function submit(): Promise<void> {
  if (!canSave.value || me.value === null) return;
  saving.value = true;
  error.value = null;
  saved.value = false;
  try {
    await changeHandle(normalised.value);
    handle.value = me.value?.user.handle ?? normalised.value;
    saved.value = true;
    rememberCooldown(me.value?.user.id ?? 0, null);
    announce("Handle updated.");
  } catch (cause) {
    if (cause instanceof ApiError && cause.code === "handle_taken") {
      error.value = cause.message || "That handle is already taken.";
    } else if (cause instanceof ApiError && cause.code === "handle_cooldown") {
      const until = cooldownFromRetryAfter(cause.retryAfter);
      if (until !== null && me.value !== null) rememberCooldown(me.value.user.id, until);
      error.value = until === null ? cause.message : null;
    } else {
      error.value =
        cause instanceof ApiError
          ? cause.message
          : cause instanceof Error
            ? cause.message
            : "The handle couldn't be changed.";
    }
  } finally {
    saving.value = false;
  }
}

onMounted(() => {
  syncFromMe();
  timer = window.setInterval(() => {
    now.value = Date.now();
    if (cooldownUntil.value !== null && cooldownUntil.value <= now.value) {
      rememberCooldown(me.value?.user.id ?? 0, null);
    }
  }, COOLDOWN_TICK_MS);
});

onBeforeUnmount(() => {
  clearInterval(timer);
});
</script>

<template>
  <section id="handle" class="section" aria-labelledby="handle-heading">
    <h2 id="handle-heading" class="section__heading">Handle</h2>

    <p v-if="!signedIn" class="section__notice muted">
      Sign in to change your handle. <RouterLink to="/login">Sign in</RouterLink>
    </p>

    <template v-else>
      <p class="section__lede muted">
        Your handle is how people mention and find you. It is currently
        <strong>@{{ current }}</strong>. Handles can be changed once every 48 hours.
      </p>

      <form @submit.prevent="submit">
        <p v-if="error" class="form__error" role="alert">{{ error }}</p>
        <p v-else-if="saved" class="form__success" role="status">Handle updated.</p>

        <p v-if="cooldownActive && cooldownUntil !== null" class="handle__cooldown" role="status">
          You changed your handle recently. You can change it again on
          {{ formatAvailability(cooldownUntil) }}.
        </p>

        <div class="field">
          <label class="field__label" for="handle-input">New handle</label>
          <div class="handle__row">
            <span class="handle__at" aria-hidden="true">@</span>
            <input
              id="handle-input"
              v-model="handle"
              class="input"
              name="handle"
              type="text"
              autocomplete="username"
              autocapitalize="none"
              spellcheck="false"
              :disabled="saving || cooldownActive"
              aria-describedby="handle-hint"
            />
          </div>
          <p id="handle-hint" class="field__hint">
            Lowercase letters, digits and underscores, 3–32 characters. Without the @.
          </p>
          <p v-if="!valid && changed" class="field__hint handle__invalid">
            Use 3–32 lowercase letters, digits or underscores.
          </p>
        </div>

        <button
          type="submit"
          class="button button--primary"
          :disabled="!canSave"
        >
          {{ saving ? "Changing…" : "Change handle" }}
        </button>
      </form>
    </template>
  </section>
</template>

<style scoped>
.handle__row {
  display: flex;
  align-items: center;
  gap: 6px;
}

.handle__at {
  flex: none;
  color: var(--text-2);
  font-size: var(--fs-16);
}

.handle__row .input {
  flex: 1;
}

.handle__cooldown {
  margin: 0 0 12px;
  padding: 10px 12px;
  border: 1px dashed var(--line-strong);
  border-radius: var(--radius-md);
  font-size: var(--fs-13);
  color: var(--text-2);
}

.handle__invalid {
  color: var(--err);
}
</style>
