<script setup lang="ts">
import { RouterLink } from "vue-router";
</script>

<template>
  <main class="page">
    <h1>Sign in</h1>
    <p class="note">
      Handle and password sign-in lands with the AUTH stream (FR-2). Accounts are admin-created
      and redeemed from a one-time invite (FR-1).
    </p>
    <nav>
      <RouterLink to="/">Back</RouterLink>
    </nav>
  </main>
</template>
