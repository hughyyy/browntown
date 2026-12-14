import { createRouter, createWebHistory } from "vue-router";
import { onUnauthorized } from "./api";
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
