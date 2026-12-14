<script setup lang="ts">
/**
 * Message text with `@handle` tokens rendered as profile links (`FR-40`,
 * `D-11`). Plain text otherwise: no `v-html`, newlines preserved, and a mention
 * whose account is not in the local cache stays text until the profile cache
 * catches up.
 */
import { computed } from "vue";
import { splitMentions, type MentionPart } from "./present";
import { useChat } from "./store";

const props = defineProps<{ body: string }>();
const emit = defineEmits<{ profile: [userId: number] }>();

const chat = useChat();

const byHandle = computed(() => {
  const map = new Map<string, number>();
  for (const person of Object.values(chat.people)) map.set(person.handle, person.id);
  return map;
});

const parts = computed(() => splitMentions(props.body));

function knownMention(part: MentionPart): boolean {
  return part.handle !== null && byHandle.value.has(part.handle);
}

function openMention(part: MentionPart): void {
  if (part.handle === null) return;
  const id = byHandle.value.get(part.handle);
  if (id !== undefined) emit("profile", id);
}
</script>

<template>
  <span class="message-body">
    <template v-for="(part, index) in parts" :key="index">
      <button
        v-if="knownMention(part)"
        type="button"
        class="message-body__mention"
        :aria-label="`Open ${part.text}'s profile`"
        @click="openMention(part)"
      >{{ part.text }}</button>
      <template v-else>{{ part.text }}</template>
    </template>
  </span>
</template>

<style scoped>
.message-body {
  display: block;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  user-select: text;
}

.message-body__mention {
  display: inline;
  padding: 0 1px;
  border: 0;
  border-radius: 3px;
  background: transparent;
  color: var(--link);
  font: inherit;
  font-weight: var(--fw-600);
  cursor: pointer;
}

.message-body__mention:hover {
  text-decoration: underline;
}
</style>
