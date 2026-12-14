<script setup lang="ts">
import { RouterLink } from "vue-router";
</script>

<template>
  <main class="page">
    <h1>BrownTown</h1>
    <p class="note">
      The conversation surface arrives with the CHAT-UI stream: list, message pane and details
      pane per FR-32.
    </p>
    <nav>
      <RouterLink to="/settings">Settings</RouterLink>
    </nav>
  </main>
</template>
