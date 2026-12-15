<script setup lang="ts">
/** The console's 403 (`FR-52a`): signed in, but not a site admin. */
import { RouterLink } from "vue-router";
</script>

<template>
  <main id="main" class="forbidden">
    <p class="forbidden__code" aria-hidden="true">403</p>
    <h1 class="forbidden__title">Admins only</h1>
    <p class="muted forbidden__text">
      This area is for site admins. If you need access, ask an admin to promote your account.
    </p>
    <div class="forbidden__actions">
      <RouterLink class="button button--primary" to="/">Back to chat</RouterLink>
      <RouterLink class="button button--quiet" to="/settings">Settings</RouterLink>
    </div>
  </main>
</template>

<style scoped>
.forbidden {
  display: flex;
  flex-direction: column;
  gap: 8px;
  align-items: center;
  justify-content: center;
  min-height: 100vh;
  min-height: 100dvh;
  padding: 32px 20px;
  text-align: center;
}

.forbidden__code {
  margin: 0;
  font-size: 64px;
  font-weight: var(--fw-600);
  line-height: 1;
  color: var(--text-3);
}

.forbidden__title {
  font-size: var(--fs-24);
}

.forbidden__text {
  max-width: 46ch;
  margin: 0;
  font-size: var(--fs-14);
}

.forbidden__actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  justify-content: center;
  margin-top: 12px;
}
</style>
