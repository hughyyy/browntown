import { createRouter, createWebHistory } from "vue-router";
import { onUnauthorized } from "./api";
import AdminForbiddenPage from "./admin/AdminForbiddenPage.vue";
import AdminActionsPage from "./admin/AdminActionsPage.vue";
import AdminAgentsPage from "./admin/AdminAgentsPage.vue";
import AdminAuditPage from "./admin/AdminAuditPage.vue";
import AdminExportPage from "./admin/AdminExportPage.vue";
import AdminFunctionsPage from "./admin/AdminFunctionsPage.vue";
import AdminGovernancePage from "./admin/AdminGovernancePage.vue";
import AdminInvitesPage from "./admin/AdminInvitesPage.vue";
import AdminLayout from "./admin/AdminLayout.vue";
import AdminLogsPage from "./admin/AdminLogsPage.vue";
import AdminMiniAppsPage from "./admin/AdminMiniAppsPage.vue";
import AdminProvidersPage from "./admin/AdminProvidersPage.vue";
import AdminUsersPage from "./admin/AdminUsersPage.vue";
import ChatPage from "./pages/ChatPage.vue";
import InvitePage from "./pages/InvitePage.vue";
import LoginPage from "./pages/LoginPage.vue";
import PairPage from "./pair/PairPage.vue";
import ProfilePage from "./pages/ProfilePage.vue";
import SettingsPage from "./pages/SettingsPage.vue";
import { useSession } from "./session";

declare module "vue-router" {
  interface RouteMeta {
    /** Needs a signed-in user; `/settings` works signed out (appearance only). */
    requiresAuth?: boolean;
    /** Admin console routes (`FR-52a`); the guard sends others to the 403 page. */
    requiresAdmin?: boolean;
  }
}

export const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: "/", name: "chat", component: ChatPage, meta: { requiresAuth: true } },
    // Deep link to one conversation; the view is the chat page and CHAT-UI reads
    // `route.params.id` (always a string). Same auth gate as `/`.
    {
      path: "/c/:id",
      name: "conversation",
      component: ChatPage,
      meta: { requiresAuth: true },
    },
    { path: "/login", name: "login", component: LoginPage },
    { path: "/invite/:code", name: "invite", component: InvitePage },
    { path: "/profile", name: "profile", component: ProfilePage, meta: { requiresAuth: true } },
    { path: "/settings", name: "settings", component: SettingsPage },
    { path: "/admin/forbidden", name: "admin-forbidden", component: AdminForbiddenPage, meta: { requiresAuth: true } },
    {
      path: "/admin",
      component: AdminLayout,
      meta: { requiresAuth: true, requiresAdmin: true },
      children: [
        { path: "", redirect: { name: "admin-providers" } },
        { path: "agents", name: "admin-agents", component: AdminAgentsPage },
        { path: "providers", name: "admin-providers", component: AdminProvidersPage },
        { path: "functions", name: "admin-functions", component: AdminFunctionsPage },
        { path: "governance", name: "admin-governance", component: AdminGovernancePage },
        { path: "actions", name: "admin-actions", component: AdminActionsPage },
        { path: "miniapps", name: "admin-miniapps", component: AdminMiniAppsPage },
        { path: "users", name: "admin-users", component: AdminUsersPage },
        { path: "invites", name: "admin-invites", component: AdminInvitesPage },
        { path: "audit", name: "admin-audit", component: AdminAuditPage },
        { path: "logs", name: "admin-logs", component: AdminLogsPage },
        { path: "export", name: "admin-export", component: AdminExportPage },
      ],
    },
    // Public: the new device opens this before it has a session (`FR-41`).
    { path: "/pair/:code", name: "pair", component: PairPage },
    { path: "/:pathMatch(.*)*", name: "not-found", redirect: "/" },
  ],
});

const session = useSession();

router.beforeEach(async (to) => {
  if (session.status.value === "unknown") await session.load();

  // A server that cannot answer `/api/me` is not "signed out": the page shows the
  // error and offers a retry instead of bouncing the person to the login form.
  if (to.meta.requiresAuth === true && session.status.value === "signed-out") {
    return { name: "login", query: { next: to.fullPath } };
  }
  // `FR-42`: a first-run account lands on the profile page once, not the chat
  // list. `POST /api/me/onboarded` clears the flag before this guard lets it go.
  if (session.signedIn.value && session.needsProfile.value && to.name !== "profile") {
    return { name: "profile" };
  }
  if (to.meta.requiresAdmin === true && session.me.value?.user.isAdmin !== true) {
    return { name: "admin-forbidden" };
  }
  if (to.name === "login" && session.signedIn.value) return { path: "/" };
  return true;
});

// One reaction to a lost session, wherever the 401 came from (`api.ts` dedupes
// the burst); never while already on the login page, so there is no loop.
onUnauthorized(() => {
  session.clear();
  const current = router.currentRoute.value;
  if (current.name === "login") return;
  void router.replace({ name: "login", query: { next: current.fullPath } });
});
