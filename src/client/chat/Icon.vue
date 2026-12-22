<script setup lang="ts">
/**
 * The chat surface's icon set: inline SVG, `currentColor`, decorative by
 * default because every caller supplies its own label.
 */
export type IconName =
  | "send"
  | "emoji"
  | "image"
  | "gif"
  | "mic"
  | "stop"
  | "play"
  | "pause"
  | "trash"
  | "edit"
  | "react"
  | "search"
  | "close"
  | "chevron-left"
  | "chevron-right"
  | "chevron-down"
  | "members"
  | "warning"
  | "refresh"
  | "plus"
  | "check"
  | "download"
  | "spinner"
  | "transcript"
  | "clock"
  | "speaker"
  | "pin"
  | "apps";

const PATHS: Record<IconName, string> = {
  send: "M4 12 20 4l-6 16-3-6-7-2Z",
  emoji: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM8.5 14.5a4.5 4.5 0 0 0 7 0M9 9h.01M15 9h.01",
  image: "M4 5h16v14H4zM4 15l4-4 4 4 3-3 5 5",
  gif: "M4 5h16v14H4zM9 9.5A2 2 0 0 0 6.5 11v2A2 2 0 0 0 9 14.5V13H8M11.5 9.5v5M14 14.5V9h3",
  mic: "M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3ZM5 11a7 7 0 0 0 14 0M12 18v3",
  stop: "M7 7h10v10H7z",
  play: "M8 5l11 7-11 7V5Z",
  pause: "M7 5h4v14H7zM14 5h4v14h-4z",
  trash: "M4 7h16M10 4h4M6 7l1 13h10l1-13M10 11v6M14 11v6",
  edit: "M4 20h4L19 9l-4-4L4 16v4ZM14 6l4 4",
  react: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM8.5 14a4 4 0 0 0 7 0M9 9.5h.01M15 9.5h.01M18 3v4M16 5h4",
  search: "M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16ZM21 21l-4.5-4.5",
  close: "M6 6l12 12M18 6 6 18",
  "chevron-left": "M15 5l-7 7 7 7",
  "chevron-right": "M9 5l7 7-7 7",
  "chevron-down": "M5 9l7 7 7-7",
  members: "M8 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM2 20a6 6 0 0 1 12 0M16 5.5a3 3 0 0 1 0 5.5M22 20a6 6 0 0 0-5-5.9",
  warning: "M12 3 22 20H2L12 3ZM12 9v5M12 17h.01",
  refresh: "M20 12a8 8 0 1 1-2.3-5.6M20 4v5h-5",
  plus: "M12 5v14M5 12h14",
  check: "M5 12l5 5L20 6",
  download: "M12 4v11M7 12l5 5 5-5M5 20h14",
  spinner: "M12 3a9 9 0 1 0 9 9",
  transcript: "M5 5h14v10H9l-4 4V5ZM8 9h8M8 12h5",
  clock: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM12 7v5l3 2",
  speaker: "M4 9h3l4-3v12l-4-3H4zM16 8a5 5 0 0 1 0 8M18.5 5.5a8.5 8.5 0 0 1 0 13",
  pin: "M9 4h6l1 7 3 3H5l3-3 1-7ZM12 14v6",
  apps: "M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z",
};

const props = withDefaults(defineProps<{ name: IconName; size?: number }>(), { size: 20 });
</script>

<template>
  <svg
    class="icon"
    :class="{ 'icon--spin': props.name === 'spinner' }"
    :width="props.size"
    :height="props.size"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.8"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
    focusable="false"
  >
    <path :d="PATHS[props.name]" />
  </svg>
</template>

<style scoped>
.icon {
  display: block;
  flex: none;
}

.icon--spin {
  animation: icon-spin 900ms linear infinite;
}

@keyframes icon-spin {
  to {
    transform: rotate(360deg);
  }
}
</style>
