<script setup lang="ts">
/**
 * Typing indicator (`FR-26`): one client-side frame per three seconds (the
 * store throttles), shown under the composer in DMs and groups only. The server
 * stamps an expiry, so a lost frame cannot leave a ghost typing forever.
 */
import { computed } from "vue";
import { useClock } from "./clock";
import { useChat } from "./store";

const props = defineProps<{ conversationId: number }>();

const chat = useChat();
const now = useClock();

const names = computed(() => {
  const list = chat.typing[props.conversationId] ?? [];
  const seen = new Set<number>();
  const result: string[] = [];
  for (const entry of list) {
    if (entry.until <= now.value) continue;
    if (entry.userId === chat.meId()) continue;
    if (seen.has(entry.userId)) continue;
    seen.add(entry.userId);
    result.push(chat.personOf(entry.userId)?.displayName ?? "Someone");
  }
  return result;
});

const label = computed(() => {
  const people = names.value;
  if (people.length === 0) return "";
  if (people.length === 1) return `${people[0]} is typing`;
  if (people.length === 2) return `${people[0]} and ${people[1]} are typing`;
  return `${people.length} people are typing`;
});
</script>

<template>
  <p v-if="label !== ''" class="typing" role="status">
    <span class="typing__dots" aria-hidden="true"><i></i><i></i><i></i></span>
    <span class="typing__text">{{ label }}…</span>
  </p>
</template>

<style scoped>
.typing {
  display: flex;
  gap: 6px;
  align-items: center;
  margin: 4px 2px 0;
  min-height: 1.4em;
  font-size: var(--fs-12);
  color: var(--text-2);
}

.typing__dots {
  display: inline-flex;
  gap: 3px;
  align-items: center;
}

.typing__dots i {
  width: 4px;
  height: 4px;
  border-radius: var(--radius-pill);
  background: var(--text-2);
  animation: typing-bounce 1.2s infinite ease-in-out;
}

.typing__dots i:nth-child(2) {
  animation-delay: 0.15s;
}

.typing__dots i:nth-child(3) {
  animation-delay: 0.3s;
}

@keyframes typing-bounce {
  0%,
  60%,
  100% {
    transform: translateY(0);
    opacity: 0.55;
  }
  30% {
    transform: translateY(-3px);
    opacity: 1;
  }
}

@media (prefers-reduced-motion: reduce) {
  .typing__dots i {
    animation: none;
  }
}
</style>
