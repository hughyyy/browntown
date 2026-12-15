<script setup lang="ts">
/**
 * Settings (`FR-4`–`FR-6`, `FR-22`, `FR-33`, `FR-39`, `NFR-2`): profile,
 * appearance, voice, sessions, about. Every section talks to the API through
 * `session.ts`; the appearance section works signed out (device-local theme).
 */
import { onMounted, ref } from "vue";
import { RouterLink, useRouter } from "vue-router";
import { useSession } from "../session";
import Avatar from "../ui/Avatar.vue";
import { announce } from "../ui/status";
import AppearanceSection from "./settings/AppearanceSection.vue";
import HandleSection from "./settings/HandleSection.vue";
import PairingSection from "./settings/PairingSection.vue";
import ProfileSection from "./settings/ProfileSection.vue";
import ReadAloudSection from "./settings/ReadAloudSection.vue";
import SessionsSection from "./settings/SessionsSection.vue";
import VoiceSection from "./settings/VoiceSection.vue";

const router = useRouter();
const { me, signedIn, signOut, load } = useSession();

const signingOut = ref(false);

onMounted(() => void load());

async function handleSignOut(): Promise<void> {
  signingOut.value = true;
  try {
    await signOut();
    announce("Signed out.");
    await router.replace({ name: "login" });
  } finally {
    signingOut.value = false;
  }
}
</script>

<template>
  <main id="main" class="settings">
    <header class="settings__header">
      <div>
        <h1>Settings</h1>
        <p v-if="signedIn && me" class="settings__who muted">
          <Avatar :url="me.user.avatarUrl" :name="me.user.displayName" :size="24" />
          {{ me.user.displayName }} <span aria-hidden="true">·</span> @{{ me.user.handle }}
        </p>
      </div>
      <div class="settings__actions">
        <RouterLink v-if="me?.user.isAdmin" class="button button--quiet" to="/admin">Admin</RouterLink>
        <RouterLink class="button button--quiet" to="/">Back to chat</RouterLink>
        <button
          v-if="signedIn"
          type="button"
          class="button"
          :disabled="signingOut"
          @click="handleSignOut"
        >
          {{ signingOut ? "Signing out…" : "Sign out" }}
        </button>
      </div>
    </header>

    <div class="settings__layout">
      <nav class="settings__nav" aria-label="Settings sections">
        <a href="#profile">Profile</a>
        <a href="#handle">Handle</a>
        <a href="#appearance">Appearance</a>
        <a href="#voice">Voice notes</a>
        <a href="#read-aloud">Read aloud</a>
        <a href="#sessions">Sessions</a>
        <a href="#pairing">Link a device</a>
        <a href="#about">About</a>
      </nav>

      <div class="settings__body">
        <ProfileSection />
        <HandleSection />
        <AppearanceSection />
        <VoiceSection />
        <ReadAloudSection />
        <SessionsSection />
        <PairingSection />

        <section id="about" class="section" aria-labelledby="about-heading">
          <h2 id="about-heading" class="section__heading">About</h2>
          <p class="muted section__lede">
            BrownTown is private to this group: no federation, no phone numbers, no outside
            contacts. Messages, media and transcripts are stored in plain text on the server’s own
            disk — this is <strong>not end-to-end encrypted</strong>, because search and automatic
            transcription read the text and audio. Backups are encrypted before they leave the
            server.
          </p>
        </section>
      </div>
    </div>
  </main>
</template>

<style scoped>
.settings {
  max-width: 960px;
  margin: 0 auto;
  padding:
    calc(24px + env(safe-area-inset-top))
    calc(20px + env(safe-area-inset-right))
    calc(48px + env(safe-area-inset-bottom))
    calc(20px + env(safe-area-inset-left));
}

.settings__header {
  display: flex;
  flex-wrap: wrap;
  gap: 16px;
  align-items: flex-start;
  justify-content: space-between;
  margin-bottom: 24px;
}

.settings__who {
  display: flex;
  gap: 8px;
  align-items: center;
  margin: 8px 0 0;
  font-size: var(--fs-14);
}

.settings__actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.settings__layout {
  display: grid;
  grid-template-columns: 180px minmax(0, 1fr);
  gap: 32px;
}

.settings__nav {
  position: sticky;
  top: 24px;
  align-self: start;
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 0;
}

.settings__nav a {
  padding: 7px 10px;
  border-radius: var(--radius-md);
  color: var(--text-2);
  font-size: var(--fs-14);
  text-decoration: none;
}

.settings__nav a:hover {
  background: var(--surface-2);
  color: var(--text);
}

.settings__body {
  min-width: 0;
}

@media (max-width: 899.98px) {
  .settings__layout {
    grid-template-columns: minmax(0, 1fr);
    gap: 16px;
  }

  .settings__nav {
    position: static;
    flex-direction: row;
    gap: 4px;
    overflow-x: auto;
    padding-bottom: 4px;
  }

  .settings__nav a {
    flex: none;
    border: 1px solid var(--line);
  }
}
</style>
