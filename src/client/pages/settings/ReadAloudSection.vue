<script setup lang="ts">
/**
 * Read-aloud settings (`FR-46`): the provider the server has routed TTS to,
 * whether this account may use it, the voice preference, and a short preview.
 * Local voices come from `speechSynthesis`; xAI voices come from
 * `GET /api/tts/voices`.
 */
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { RouterLink } from "vue-router";
import {
  loadTtsVoices,
  localTtsVoice,
  previewTtsVoice,
  saveLocalTtsVoice,
  readAloud,
  stopReadAloud,
  systemVoices,
  ttsProviderLabel,
  watchSystemVoices,
  type TtsProvider,
  type TtsVoice,
  type TtsVoices,
} from "../../chat/read-aloud";
import { useSession } from "../../session";
import { announce } from "../../ui/status";

const { me, signedIn, saveMediaPreferences } = useSession();

const info = ref<TtsVoices | null>(null);
const loading = ref(true);
const error = ref<string | null>(null);
const system = ref<TtsVoice[]>([]);
const selectedVoice = ref("");
const savingVoice = ref(false);
let stopWatchingVoices: () => void = () => undefined;

const provider = computed<TtsProvider | null>(() => info.value?.provider ?? null);
const providerLabel = computed(() => ttsProviderLabel(provider.value));
const entitled = computed(() => info.value?.entitled ?? false);
const previewing = computed(() => readAloud.previewing.value);
const previewBusy = computed(() => readAloud.status.value === "loading");
const previewPlaying = computed(
  () => previewing.value && (readAloud.status.value === "playing" || readAloud.status.value === "paused"),
);
const previewError = computed(() => readAloud.error.value);

const entitlementText = computed(() => {
  if (info.value === null) return "Read aloud is unavailable right now.";
  if (info.value.provider === "local") return "Available in this browser on this device.";
  if (info.value.entitled) return "xAI voice is enabled for this account.";
  return "xAI voice is not enabled for your account. Ask an admin to enable it.";
});

const voices = computed<TtsVoice[]>(() => {
  const seen = new Set<string>();
  const options: TtsVoice[] = [];
  const add = (voice: TtsVoice): void => {
    if (seen.has(voice.id)) return;
    seen.add(voice.id);
    options.push(voice);
  };
  if (info.value !== null && info.value.provider === "local") {
    if (info.value.entitled) add({ id: "", label: "System default" });
    for (const voice of system.value) add(voice);
    for (const voice of info.value.voices) add(voice);
  } else if (info.value !== null) {
    for (const voice of info.value.voices) add(voice);
  }
  const current = selectedVoice.value;
  if (current !== "" && !seen.has(current)) {
    add({ id: current, label: `${current} (unavailable here)` });
  }
  return options;
});

const canPreview = computed(
  () =>
    info.value !== null &&
    entitled.value &&
    provider.value === "local" &&
    !previewBusy.value,
);

function chooseDefaultVoice(details: TtsVoices): void {
  const saved =
    details.provider === "local" ? localTtsVoice() : (me.value?.media.ttsVoice ?? null);
  if (saved !== null && saved !== "") {
    selectedVoice.value = saved;
    return;
  }
  const options = details.provider === "local" ? system.value : details.voices;
  selectedVoice.value =
    details.defaultVoice !== null &&
    (options.length === 0 || options.some((voice) => voice.id === details.defaultVoice))
      ? details.defaultVoice
      : provider.value === "local"
        ? ""
        : (options[0]?.id ?? "");
}

function refreshSystemVoices(): void {
  system.value = systemVoices();
}

async function load(force = false): Promise<void> {
  loading.value = true;
  error.value = null;
  try {
    const details = await loadTtsVoices(force);
    info.value = details;
    chooseDefaultVoice(details);
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : "Read aloud is unavailable.";
  } finally {
    loading.value = false;
  }
}

async function saveVoice(value: string): Promise<void> {
  if (savingVoice.value || me.value === null) return;
  if (previewing.value) stopReadAloud();
  const previous = selectedVoice.value;
  selectedVoice.value = value;
  savingVoice.value = true;
  error.value = null;
  try {
    // Browser voice ids are not in the server catalog; keep them on this device.
    if (provider.value === "local") {
      saveLocalTtsVoice(value === "" ? null : value);
      announce("Read-aloud voice saved on this device.");
    } else {
      await saveMediaPreferences({ ttsVoice: value === "" ? null : value });
      announce("Read-aloud voice saved.");
    }
  } catch (cause) {
    selectedVoice.value = previous;
    error.value =
      cause instanceof Error ? cause.message : "The read-aloud voice couldn't be saved.";
  } finally {
    savingVoice.value = false;
  }
}

async function preview(): Promise<void> {
  if (!canPreview.value) return;
  error.value = null;
  try {
    await previewTtsVoice(selectedVoice.value === "" ? null : selectedVoice.value);
  } catch {
    // The manager keeps the inline preview error; Settings shows it below.
  }
}

function stopPreview(): void {
  stopReadAloud();
}

onMounted(() => {
  refreshSystemVoices();
  stopWatchingVoices = watchSystemVoices(() => {
    refreshSystemVoices();
    if (info.value?.provider === "local" && selectedVoice.value === "") {
      // Keep "System default"; the list is only for an explicit choice.
    }
  });
  if (signedIn.value) void load();
  else loading.value = false;
});

onBeforeUnmount(() => {
  stopWatchingVoices();
  if (previewing.value) stopReadAloud();
});
</script>

<template>
  <section id="read-aloud" class="section" aria-labelledby="read-aloud-heading">
    <h2 id="read-aloud-heading" class="section__heading">Read aloud</h2>
    <p class="muted section__lede">
      Reading a text message aloud uses the provider the server has routed TTS to. One message
      plays at a time.
    </p>

    <p v-if="!signedIn" class="section__notice muted">
      Sign in to choose a read-aloud voice. <RouterLink to="/login">Sign in</RouterLink>
    </p>

    <template v-else>
      <p v-if="loading" class="muted section__notice" role="status">Checking read-aloud…</p>
      <p v-else-if="error" class="form__error" role="alert">
        {{ error }}
        <button type="button" class="button button--quiet" @click="load(true)">Retry</button>
      </p>

      <template v-else-if="info !== null">
        <div class="read-aloud-grid">
          <div class="read-aloud-card">
            <span class="field__label">Provider</span>
            <strong class="read-aloud-value">{{ providerLabel }}</strong>
            <span class="field__hint">{{ entitlementText }}</span>
          </div>

          <label class="read-aloud-card" for="read-aloud-voice">
            <span class="field__label">Voice</span>
            <select
              id="read-aloud-voice"
              class="select"
              :value="selectedVoice"
              :disabled="!entitled || savingVoice || voices.length === 0"
              @change="saveVoice(($event.target as HTMLSelectElement).value)"
            >
              <option v-if="voices.length === 0" value="">No voices reported</option>
              <option v-for="voice in voices" :key="voice.id" :value="voice.id">
                {{ voice.label }}
              </option>
            </select>
            <span class="field__hint">
              {{
                savingVoice
                  ? "Saving…"
                  : provider === "local"
                    ? "Saved on this device."
                    : "Saved on your account."
              }}
            </span>
          </label>
        </div>

        <div class="read-aloud-actions">
          <button
            v-if="previewing"
            type="button"
            class="button button--quiet"
            @click="stopPreview"
          >
            Stop preview
          </button>
          <button
            v-else
            type="button"
            class="button button--primary"
            :disabled="!canPreview"
            @click="preview"
          >
            {{ previewBusy ? "Preparing…" : "Preview" }}
          </button>
          <span v-if="previewPlaying && !previewBusy" class="muted read-aloud-status" role="status">
            {{ readAloud.status.value === "paused" ? "Preview paused." : "Playing preview…" }}
          </span>
          <span v-if="previewBusy && previewing" class="muted read-aloud-status" role="status">
            Preparing preview…
          </span>
          <span v-if="previewError" class="form__error" role="alert">{{ previewError }}</span>
        </div>

        <p v-if="info.provider === 'xai'" class="section__notice muted">
          Preview is available for the browser voice. With xAI, use Read aloud on a text message;
          the server renders that message through the selected xAI voice.
        </p>

      </template>
    </template>
  </section>
</template>

<style scoped>
.read-aloud-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1.4fr);
  gap: 12px;
  margin-bottom: 14px;
}

.read-aloud-card {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.read-aloud-value {
  font-size: var(--fs-16);
}

.read-aloud-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  align-items: center;
}

.read-aloud-status {
  font-size: var(--fs-13);
}

@media (max-width: 640px) {
  .read-aloud-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
