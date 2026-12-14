<script setup lang="ts">
/**
 * The visible frame (`FR-32`, `FR-34`, `FR-35`):
 *
 * - Desktop: `nav 280px | thread 1fr | aside 320px`, the aside collapsible from
 *   the conversation header's members button.
 * - At or below 900 px: one pane at a time with a back affordance.
 * - The aside carries its own header and close control; closing it returns
 *   focus to the members button that opened it.
 * - The composer slot is pinned to the bottom of the thread pane and pads for
 *   the home indicator; CHAT-UI fills it in wave 2.
 * - Skip link, focus rings (base.css) and a polite status region (`App.vue`).
 */
import { nextTick, provide, readonly, ref, watch } from "vue";
import { announce } from "../ui/status";
import { NARROW_QUERY, useMediaQuery } from "../ui/useMediaQuery";
import { SHELL_KEY, type ShellApi, type ShellPane } from "./shell";

const narrow = useMediaQuery(NARROW_QUERY);
const pane = ref<ShellPane>("nav");
const asideOpen = ref(true);

const navEl = ref<HTMLElement | null>(null);
const threadEl = ref<HTMLElement | null>(null);
const asideEl = ref<HTMLElement | null>(null);

const PANE_NAMES: Record<ShellPane, string> = {
  nav: "conversations",
  thread: "conversation",
  aside: "details",
};

async function show(next: ShellPane): Promise<void> {
  if (next === "aside") asideOpen.value = true;
  // Narrow: one pane at a time, so the details column exists only while its pane
  // is the one on screen. The header's aria-expanded reads this truth.
  else if (narrow.value) asideOpen.value = false;
  const changed = pane.value !== next;
  pane.value = next;
  if (!narrow.value || !changed) return;
  announce(`Showing ${PANE_NAMES[next]}.`);
  await nextTick();
  const target = next === "nav" ? navEl.value : next === "thread" ? threadEl.value : asideEl.value;
  target?.focus();
}

function back(): void {
  void show("nav");
}

/** Fragment navigation alone leaves focus on `<body>` in Chrome; move it. */
function skipToThread(event: MouseEvent): void {
  const target = threadEl.value;
  if (!target) return;
  event.preventDefault();
  target.focus();
  target.scrollIntoView({ block: "start" });
}

const MEMBERS_TOGGLE_ID = "thread-members-toggle";

function focusMembersToggle(): void {
  const target = document.getElementById(MEMBERS_TOGGLE_ID);
  if (target instanceof HTMLElement) target.focus();
  else threadEl.value?.focus();
}

async function openAside(): Promise<void> {
  asideOpen.value = true;
  if (narrow.value) {
    await show("aside");
    return;
  }
  announce("Details shown.");
}

async function closeAside(restoreFocus = true): Promise<void> {
  asideOpen.value = false;
  if (narrow.value && pane.value === "aside") {
    await show("thread");
  } else if (pane.value === "aside") {
    pane.value = "thread";
  }
  if (restoreFocus) {
    await nextTick();
    focusMembersToggle();
  }
  announce(narrow.value ? "Details closed." : "Details hidden.");
}

/**
 * The conversation header's members button: opens the details column on
 * desktop and narrow alike, and closes it where the button is still visible.
 * The aside's own close control is the way back from the narrow aside.
 */
function toggleAside(): void {
  if (asideOpen.value && (!narrow.value || pane.value === "aside")) {
    void closeAside(false);
    return;
  }
  void openAside();
}

// A phone rotation lands on the list rather than a half-visible pane.
watch(narrow, (isNarrow) => {
  if (isNarrow) {
    pane.value = "nav";
    asideOpen.value = false;
  }
});

const shell: ShellApi = {
  pane: readonly(pane),
  narrow,
  asideOpen: readonly(asideOpen),
  show: (next) => void show(next),
  back,
  toggleAside,
};
provide(SHELL_KEY, shell);
</script>

<template>
  <div class="shell" :class="{ 'shell--with-aside': asideOpen }" :data-pane="pane">
    <a class="skip-link" href="#shell-thread" @click="skipToThread">Skip to conversation</a>

    <nav
      ref="navEl"
      class="shell__pane shell__nav"
      aria-label="Conversations and people"
      tabindex="-1"
    >
      <div class="shell__nav-body">
        <slot name="nav" />
      </div>
    </nav>

    <main ref="threadEl" id="shell-thread" class="shell__pane shell__thread" tabindex="-1">
      <button v-if="narrow && pane !== 'nav'" type="button" class="shell__back" @click="back">
        ← Conversations
      </button>
      <div class="shell__scroll">
        <slot />
      </div>
      <div v-if="$slots.composer" class="shell__composer">
        <slot name="composer" />
      </div>
    </main>

    <aside
      v-if="asideOpen"
      id="thread-aside"
      ref="asideEl"
      class="shell__pane shell__aside"
      aria-labelledby="details-heading"
      tabindex="-1"
    >
      <header class="shell__aside-head">
        <h2 id="details-heading" class="shell__aside-title">Details</h2>
        <button
          type="button"
          class="shell__aside-close"
          aria-label="Close details"
          title="Close details"
          @click="closeAside()"
        >
          ×
        </button>
      </header>
      <div class="shell__scroll">
        <slot name="aside" />
      </div>
    </aside>
  </div>
</template>

<style scoped>
.shell {
  display: grid;
  grid-template-columns: 280px minmax(0, 1fr);
  height: 100vh;
  height: 100dvh;
  overflow: hidden;
  background: var(--bg);
}

.shell--with-aside {
  grid-template-columns: 280px minmax(0, 1fr) 320px;
}

.shell__pane {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}

.shell__pane:focus-visible {
  outline: var(--focus-ring-width) solid var(--focus-ring);
  outline-offset: calc(-1 * var(--focus-ring-width));
}

.shell__nav {
  background: var(--surface-1);
  border-right: 1px solid var(--line);
  padding-top: env(safe-area-inset-top);
  padding-left: env(safe-area-inset-left);
}

.shell__nav-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
}

.shell__thread {
  background: var(--bg);
}

.shell__aside {
  background: var(--surface-1);
  border-left: 1px solid var(--line);
  padding-top: env(safe-area-inset-top);
  padding-right: env(safe-area-inset-right);
}

.shell__aside-head {
  display: flex;
  flex: none;
  gap: 8px;
  align-items: center;
  justify-content: space-between;
  padding: 12px 12px 8px 16px;
  border-bottom: 1px solid var(--line);
}

.shell__aside-title {
  font-size: var(--fs-13);
  font-weight: var(--fw-600);
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--text-2);
}

.shell__aside-close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border: 1px solid var(--line);
  border-radius: var(--radius-pill);
  background: transparent;
  color: var(--text-2);
  font: inherit;
  font-size: 20px;
  line-height: 1;
  cursor: pointer;
}

.shell__aside-close:hover {
  background: var(--surface-2);
  color: var(--text);
}

.shell__scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
}

.shell__composer {
  flex: none;
  border-top: 1px solid var(--line);
  background: var(--surface-1);
  padding:
    12px calc(16px + env(safe-area-inset-right))
    calc(12px + env(safe-area-inset-bottom))
    calc(16px + env(safe-area-inset-left));
}

.shell__back {
  flex: none;
  align-self: flex-start;
  margin: 8px 12px 0;
  padding: 6px 12px;
  border: 1px solid var(--line);
  border-radius: var(--radius-pill);
  background: var(--surface-1);
  color: var(--text);
  font: inherit;
  font-size: var(--fs-14);
  cursor: pointer;
}

@media (max-width: 899.98px) {
  .shell,
  .shell--with-aside {
    grid-template-columns: minmax(0, 1fr);
  }

  .shell__pane {
    display: none;
  }

  .shell[data-pane="nav"] .shell__nav,
  .shell[data-pane="thread"] .shell__thread,
  .shell[data-pane="aside"] .shell__aside {
    display: flex;
  }

  .shell__nav,
  .shell__aside {
    border: 0;
  }
}
</style>
