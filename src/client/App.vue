<script setup lang="ts">
import { RouterView } from "vue-router";
import { statusMessage } from "./ui/status";
</script>

<template>
  <RouterView />
  <!-- The one polite live region (`FR-34`); screens call `announce()` from ui/status. -->
  <div class="visually-hidden" aria-live="polite" aria-atomic="true">{{ statusMessage }}</div>
</template>
