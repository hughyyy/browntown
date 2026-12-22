<script setup lang="ts">
/**
 * Profile (`FR-4`, `FR-5`, `FR-6`): display name, status message, avatar with a
 * local square-crop preview before upload. Writes `PATCH /api/me` and
 * `POST /api/me/avatar` (multipart, ≤5 MB).
 */
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { ApiError } from "../../api";
import { useSession } from "../../session";
import Avatar from "../../ui/Avatar.vue";
import { announce } from "../../ui/status";
import { cropSquare } from "./avatar";
import {
  ensureFlair,
  flairs,
  governanceError,
  setMyFlair,
} from "../../chat/governance";

const MAX_AVATAR_BYTES = 5 * 1024 * 1024;

const { me, signedIn, patch, uploadAvatar } = useSession();

const displayName = ref("");
const statusText = ref("");
const saving = ref(false);
const error = ref<string | null>(null);
const saved = ref(false);
let initialised = false;

watch(
  me,
  (value) => {
    if (!value || initialised) return;
    initialised = true;
    displayName.value = value.user.displayName;
    statusText.value = value.user.statusText ?? "";
  },
  { immediate: true },
);

const nameLength = computed(() => displayName.value.trim().length);
const statusLength = computed(() => statusText.value.length);
const canSave = computed(
  () => signedIn.value && nameLength.value >= 1 && nameLength.value <= 32 && statusLength.value <= 140,
);

async function save(): Promise<void> {
  if (!canSave.value) return;
  saving.value = true;
  error.value = null;
  saved.value = false;
  try {
    await patch({
      displayName: displayName.value.trim(),
      statusText: statusText.value.trim() === "" ? null : statusText.value.trim(),
    });
    saved.value = true;
    announce("Profile saved.");
  } catch (cause) {
    error.value = cause instanceof ApiError ? cause.message : "The profile could not be saved.";
  } finally {
    saving.value = false;
  }
}

/* ---- avatar ---- */

const avatarFile = ref<Blob | null>(null);
const avatarPreview = ref<string | null>(null);
const avatarBusy = ref(false);
const avatarError = ref<string | null>(null);

function releasePreview(): void {
  if (avatarPreview.value) URL.revokeObjectURL(avatarPreview.value);
  avatarPreview.value = null;
}

onBeforeUnmount(releasePreview);

async function onFileChosen(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  avatarError.value = null;
  if (file.size > MAX_AVATAR_BYTES) {
    avatarError.value = "That image is larger than 5 MB.";
    return;
  }
  try {
    const cropped = await cropSquare(file);
    releasePreview();
    avatarFile.value = cropped;
    avatarPreview.value = URL.createObjectURL(cropped);
  } catch {
    avatarError.value = "That file could not be read as an image.";
  }
}

async function saveAvatar(): Promise<void> {
  if (!avatarFile.value) return;
  avatarBusy.value = true;
  avatarError.value = null;
  try {
    await uploadAvatar(avatarFile.value);
    avatarFile.value = null;
    releasePreview();
    announce("Avatar updated.");
  } catch (cause) {
    avatarError.value = cause instanceof ApiError ? cause.message : "The avatar could not be uploaded.";
  } finally {
    avatarBusy.value = false;
  }
}

/* ---- flair ---- */

const flair = ref("");
const flairTouched = ref(false);
const flairSaving = ref(false);
const flairError = ref<string | null>(null);
const flairSaved = ref(false);
const flairMeId = computed(() => me.value?.user.id ?? 0);
const flairLength = computed(() => [...flair.value.trim()].length);
const canSaveFlair = computed(() => signedIn.value && flairLength.value <= 16);

watch(
  flairMeId,
  (id) => {
    if (id > 0) void ensureFlair(id);
  },
  { immediate: true },
);

watch(
  () => (flairMeId.value > 0 ? flairs[flairMeId.value] : undefined),
  (view) => {
    if (view === undefined) return;
    if (!flairTouched.value) flair.value = view.flair ?? "";
  },
  { immediate: true },
);

function onFlairInput(): void {
  flairTouched.value = true;
  flairSaved.value = false;
}

async function saveFlair(): Promise<void> {
  if (!canSaveFlair.value || flairSaving.value) return;
  const trimmed = flair.value.trim();
  if ([...trimmed].length > 16) return;
  flairSaving.value = true;
  flairError.value = null;
  flairSaved.value = false;
  try {
    const saved = await setMyFlair(trimmed === "" ? null : trimmed);
    flair.value = saved.flair ?? "";
    flairTouched.value = false;
    flairSaved.value = true;
    announce("Flair saved.");
  } catch (cause) {
    flairError.value =
      cause instanceof ApiError && cause.status !== 0
        ? cause.message !== ""
          ? cause.message
          : "The flair could not be saved."
        : governanceError(cause, "The flair could not be saved.");
  } finally {
    flairSaving.value = false;
  }
}
</script>

<template>
  <section id="profile" class="section" aria-labelledby="profile-heading">
    <h2 id="profile-heading" class="section__heading">Profile</h2>

    <p v-if="!signedIn" class="section__notice muted">
      Sign in to edit your profile. <RouterLink to="/login">Sign in</RouterLink>
    </p>

    <template v-else>
      <div class="avatar-row">
        <Avatar
          :url="avatarPreview ?? me?.user.avatarUrl ?? null"
          :name="me?.user.displayName ?? 'You'"
          :size="72"
        />
        <div class="avatar-row__controls">
          <label class="field__label" for="avatar-file">Avatar</label>
          <input
            id="avatar-file"
            class="avatar-row__file"
            type="file"
            accept="image/*"
            :disabled="avatarBusy"
            @change="onFileChosen"
          />
          <p class="field__hint">Cropped to a square in the browser. JPEG, PNG, WebP or HEIC, up to 5 MB.</p>
          <p v-if="avatarError" class="form__error" role="alert">{{ avatarError }}</p>
          <button
            v-if="avatarFile"
            type="button"
            class="button"
            :disabled="avatarBusy"
            @click="saveAvatar"
          >
            {{ avatarBusy ? "Uploading…" : "Use this avatar" }}
          </button>
        </div>
      </div>

      <form @submit.prevent="save">
        <p v-if="error" class="form__error" role="alert">{{ error }}</p>
        <p v-else-if="saved" class="form__success" role="status">Profile saved.</p>

        <div class="field">
          <label class="field__label" for="profile-name">Display name</label>
          <input
            id="profile-name"
            v-model="displayName"
            class="input"
            name="display-name"
            type="text"
            maxlength="32"
            required
            :disabled="saving"
          />
          <span class="counter">{{ nameLength }}/32</span>
        </div>

        <div class="field">
          <label class="field__label" for="profile-status">Status message</label>
          <textarea
            id="profile-status"
            v-model="statusText"
            class="textarea"
            name="status-text"
            maxlength="140"
            rows="2"
            aria-describedby="profile-status-hint"
            :disabled="saving"
          ></textarea>
          <span class="counter">{{ statusLength }}/140</span>
          <p id="profile-status-hint" class="field__hint">
            Plain text, shown on your profile card. Leave it empty to clear it.
          </p>
        </div>

        <p class="field__hint">Handle <strong>@{{ me?.user.handle }}</strong>. Change it in Settings.</p>

        <button type="submit" class="button button--primary" :disabled="!canSave || saving">
          {{ saving ? "Saving…" : "Save profile" }}
        </button>
      </form>

      <form class="flair-form" @submit.prevent="saveFlair">
        <h3 class="flair-form__title">Flair</h3>
        <p class="field__hint flair-form__lede">
          A short label shown beside your name everywhere, up to 16 characters.
        </p>
        <p v-if="flairError" class="form__error" role="alert">{{ flairError }}</p>
        <p v-else-if="flairSaved" class="form__success" role="status">Flair saved.</p>

        <div class="field">
          <label class="field__label" for="profile-flair">Your flair</label>
          <input
            id="profile-flair"
            v-model="flair"
            class="input"
            name="flair"
            type="text"
            maxlength="16"
            aria-describedby="profile-flair-hint"
            :disabled="flairSaving"
            @input="onFlairInput"
          />
          <span class="counter">{{ flairLength }}/16</span>
          <p id="profile-flair-hint" class="field__hint">Leave it empty to clear your flair.</p>
        </div>

        <button type="submit" class="button" :disabled="!canSaveFlair || flairSaving">
          {{ flairSaving ? "Saving…" : "Save flair" }}
        </button>
      </form>
    </template>
  </section>
</template>

<style scoped>
.avatar-row {
  display: flex;
  flex-wrap: wrap;
  gap: 16px;
  align-items: flex-start;
  margin-bottom: 24px;
}

.avatar-row__controls {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.avatar-row__file {
  max-width: 100%;
  font: inherit;
  font-size: var(--fs-14);
  color: var(--text-2);
}

.flair-form {
  margin-top: 24px;
  padding-top: 24px;
  border-top: 1px solid var(--line);
}

.flair-form__title {
  margin-bottom: 4px;
  font-size: var(--fs-16);
}

.flair-form__lede {
  margin-bottom: 12px;
}
</style>
