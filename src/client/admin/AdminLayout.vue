<script setup lang="ts">
/**
 * The admin console shell (`FR-52a`, `D-44`): the working FR-52 screens, with
 * the remaining areas reserved as disabled entries until they land. The router
 * guard has already established that the signed-in account is an admin.
 */
import { RouterLink, RouterView } from "vue-router";
import { useSession } from "../session";

const { me } = useSession();

const LATER = ["Usage"] as const;
</script>

<template>
  <main id="main" class="admin">
    <header class="admin__header">
      <div class="admin__identity">
        <p class="admin__kicker">Admin</p>
        <h1 class="admin__title">Console</h1>
        <p v-if="me" class="admin__who muted">
          {{ me.user.displayName }} <span aria-hidden="true">·</span> @{{ me.user.handle }}
        </p>
      </div>
      <div class="admin__actions">
        <RouterLink class="button button--quiet" to="/settings">Settings</RouterLink>
        <RouterLink class="button button--quiet" to="/">Back to chat</RouterLink>
      </div>
    </header>

    <div class="admin__layout">
      <nav class="admin__nav" aria-label="Admin sections">
        <RouterLink class="admin__nav-link" to="/admin/agents">Agents</RouterLink>
        <RouterLink class="admin__nav-link" to="/admin/providers">Providers</RouterLink>
        <RouterLink class="admin__nav-link" to="/admin/functions">Functions</RouterLink>
        <RouterLink class="admin__nav-link" to="/admin/governance">Governance</RouterLink>
        <RouterLink class="admin__nav-link" to="/admin/actions">Actions</RouterLink>
        <RouterLink class="admin__nav-link" to="/admin/miniapps">Mini-apps</RouterLink>
        <RouterLink class="admin__nav-link" to="/admin/users">Users</RouterLink>
        <RouterLink class="admin__nav-link" to="/admin/invites">Invites</RouterLink>
        <RouterLink class="admin__nav-link" to="/admin/audit">Audit</RouterLink>
        <RouterLink class="admin__nav-link" to="/admin/logs">Logs</RouterLink>
        <RouterLink class="admin__nav-link" to="/admin/export">Export</RouterLink>

        <div class="admin__later">
          <h2 class="admin__later-title">Later</h2>
          <ul class="admin__later-list">
            <li v-for="name in LATER" :key="name" class="admin__later-item" aria-disabled="true">
              <span>{{ name }}</span>
              <span class="admin__soon">Soon</span>
            </li>
          </ul>
        </div>
      </nav>

      <section class="admin__body">
        <RouterView />
      </section>
    </div>
  </main>
</template>

<style scoped>
.admin {
  max-width: 1100px;
  margin: 0 auto;
  padding:
    calc(24px + env(safe-area-inset-top))
    calc(20px + env(safe-area-inset-right))
    calc(48px + env(safe-area-inset-bottom))
    calc(20px + env(safe-area-inset-left));
}

.admin__header {
  display: flex;
  flex-wrap: wrap;
  gap: 16px;
  align-items: flex-start;
  justify-content: space-between;
  margin-bottom: 24px;
}

.admin__kicker {
  margin: 0 0 2px;
  font-size: var(--fs-12);
  font-weight: var(--fw-600);
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--text-2);
}

.admin__title {
  font-size: var(--fs-24);
}

.admin__who {
  margin: 6px 0 0;
  font-size: var(--fs-14);
}

.admin__actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.admin__layout {
  display: grid;
  grid-template-columns: 200px minmax(0, 1fr);
  gap: 28px;
  align-items: start;
}

.admin__nav {
  position: sticky;
  top: 16px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.admin__nav-link {
  padding: 8px 12px;
  border-radius: var(--radius-md);
  color: var(--text-2);
  font-size: var(--fs-14);
  font-weight: var(--fw-600);
  text-decoration: none;
}

.admin__nav-link:hover {
  background: var(--surface-2);
  color: var(--text);
}

.admin__nav-link.router-link-active {
  background: var(--surface-2);
  color: var(--text);
  box-shadow: inset 3px 0 0 var(--accent);
}

.admin__later {
  margin-top: 20px;
  padding-top: 16px;
  border-top: 1px solid var(--line);
}

.admin__later-title {
  margin: 0 0 6px 12px;
  font-size: var(--fs-11);
  font-weight: var(--fw-600);
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--text-2);
}

.admin__later-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.admin__later-item {
  display: flex;
  gap: 8px;
  align-items: center;
  justify-content: space-between;
  padding: 6px 12px;
  color: var(--text-3);
  font-size: var(--fs-13);
}

.admin__soon {
  padding: 0 5px;
  border: 1px solid var(--line);
  border-radius: var(--radius-pill);
  font-size: var(--fs-11);
  letter-spacing: 0.04em;
  text-transform: uppercase;
}

.admin__body {
  min-width: 0;
}

@media (max-width: 800px) {
  .admin__layout {
    grid-template-columns: minmax(0, 1fr);
    gap: 16px;
  }

  .admin__nav {
    position: static;
    flex-direction: row;
    flex-wrap: wrap;
    align-items: center;
  }

  .admin__later {
    display: none;
  }
}
</style>
