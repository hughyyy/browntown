<script setup lang="ts">
/**
 * First-run profile (`FR-42`, `D-37`): display name, avatar, status, theme and
 * transcript mode, then “Continue to chat” or “Skip for now”. Both mark the
 * account onboarded (`POST /api/me/onboarded`) so the redirect happens once.
 */
import { ref } from "vue";
import { useRouter } from "vue-router";
import { ApiError } from "../api";
import { useSession } from "../session";
import { announce } from "../ui/status";
import AppearanceSection from "./settings/AppearanceSection.vue";
import ProfileSection from "./settings/ProfileSection.vue";
import VoiceSection from "./settings/VoiceSection.vue";

const router = useRouter();
const { completeOnboarding } = useSession();

const finishing = ref(false);
const error = ref<string | null>(null);

async function finish(skipped: boolean): Promise<void> {
  if (finishing.value) return;
  finishing.value = true;
  error.value = null;
  try {
    await completeOnboarding();
    announce(
      skipped
        ? "You can finish your profile in Settings."
        : "Profile saved. Welcome to BrownTown.",
    );
    await router.replace({ name: "chat" });
  } catch (cause) {
    error.value =
      cause instanceof ApiError
        ? cause.message
        : cause instanceof Error
          ? cause.message
          : "Your profile couldn't be saved.";
  } finally {
    finishing.value = false;
  }
}
</script>

<template>
  <main id="main" class="onboarding">
    <header class="onboarding__header">
      <h1>Set up your profile</h1>
      <p class="muted onboarding__lede">
        This is how the group will see you. Everything here can be changed later in Settings.
      </p>
    </header>

    <div class="onboarding__sections">
      <ProfileSection />
      <AppearanceSection />
      <VoiceSection />
    </div>

    <footer class="onboarding__actions">
      <p v-if="error" class="form__error" role="alert">{{ error }}</p>
      <div class="onboarding__buttons">
        <button
          type="button"
          class="button button--quiet"
          :disabled="finishing"
          @click="finish(true)"
        >
          Skip for now
        </button>
        <button
          type="button"
          class="button button--primary"
          :disabled="finishing"
          @click="finish(false)"
        >
          {{ finishing ? "Saving…" : "Continue to chat" }}
        </button>
      </div>
    </footer>
  </main>
</template>

<style scoped>
.onboarding {
  max-width: 720px;
  margin: 0 auto;
  padding:
    calc(24px + env(safe-area-inset-top))
    calc(20px + env(safe-area-inset-right))
    calc(24px + env(safe-area-inset-bottom))
    calc(20px + env(safe-area-inset-left));
}

.onboarding__header {
  margin-bottom: 24px;
}

.onboarding__lede {
  margin: 8px 0 0;
  font-size: var(--fs-14);
}

.onboarding__sections {
  display: flex;
  flex-direction: column;
}

.onboarding__actions {
  position: sticky;
  bottom: 0;
  margin-top: 8px;
  padding: 16px 0 calc(8px + env(safe-area-inset-bottom));
  border-top: 1px solid var(--line);
  background: var(--bg);
}

.onboarding__buttons {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  justify-content: flex-end;
}

@media (max-width: 480px) {
  .onboarding__buttons .button {
    flex: 1;
  }
}
</style>
