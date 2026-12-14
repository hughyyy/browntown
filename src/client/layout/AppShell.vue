<script setup lang="ts">
/**
 * The visible frame (`FR-32`, `FR-34`, `FR-35`):
 *
 * - Desktop: `nav 280px | thread 1fr | aside 320px`, the aside collapsible.
 * - At or below 900 px: one pane at a time with a back affordance.
 * - The composer slot is pinned to the bottom of the thread pane and pads for
 *   the home indicator; CHAT-UI fills it in wave 2.
 * - Skip link, focus rings (base.css) and a polite status region (`App.vue`).
 */
import { computed, nextTick, provide, readonly, ref, watch } from "vue";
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

function toggleAside(): void {
  // Narrow: one pane at a time, so the footer button opens/closes the pane.
  if (narrow.value) {
    void show(pane.value === "aside" ? "nav" : "aside");
    return;
  }
  asideOpen.value = !asideOpen.value;
  if (!asideOpen.value && pane.value === "aside") pane.value = "thread";
  announce(asideOpen.value ? "Details shown." : "Details hidden.");
}

// A phone rotation lands on the list rather than a half-visible pane.
watch(narrow, (isNarrow) => {
  if (isNarrow) pane.value = "nav";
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

const asideToggleLabel = computed(() => {
  if (narrow.value) return pane.value === "aside" ? "Back to conversations" : "Details";
  return asideOpen.value ? "Hide details" : "Show details";
});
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
      <div class="shell__nav-foot">
        <button
          type="button"
          class="button button--quiet"
          :aria-pressed="narrow ? undefined : asideOpen"
          @click="toggleAside"
        >
          {{ asideToggleLabel }}
        </button>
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
      ref="asideEl"
      class="shell__pane shell__aside"
      aria-label="Details"
      tabindex="-1"
    >
      <button v-if="narrow" type="button" class="shell__back" @click="back">
        ← Conversations
      </button>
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

.shell__nav-foot {
  flex: none;
  padding: 8px 12px calc(8px + env(safe-area-inset-bottom));
  border-top: 1px solid var(--line);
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
