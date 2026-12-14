<script setup lang="ts">
/**
 * Live activity in DMs and groups (`FR-48`, `D-45`): up to three avatars for
 * the members typing or recording, a microphone badge for recorders, the
 * classic bouncing dots for typers, “+N” beyond three, and a text form. The
 * reader never appears; entries expire on the `until` the server sent.
 */
import { computed } from "vue";
import Avatar from "../ui/Avatar.vue";
import Icon from "./Icon.vue";
import { useClock } from "./clock";
import { useChat } from "./store";

const props = defineProps<{ conversationId: number }>();

type ActivityKind = "typing" | "recording";

interface Participant {
  userId: number;
  kind: ActivityKind;
  name: string;
  avatarUrl: string | null;
}

const chat = useChat();
const now = useClock();

const participants = computed<Participant[]>(() => {
  const byUser = new Map<number, ActivityKind>();
  for (const entry of chat.typing[props.conversationId] ?? []) {
    if (entry.until > now.value && entry.userId !== chat.meId()) {
      byUser.set(entry.userId, "typing");
    }
  }
  for (const [key, entry] of Object.entries(chat.activity[props.conversationId] ?? {})) {
    const userId = Number(key);
    if (entry.until > now.value && userId !== chat.meId()) {
      // A recording outranks a stale typing entry for the same person.
      byUser.set(userId, "recording");
    }
  }
  return [...byUser.entries()]
    .map(([userId, kind]) => {
      const person = chat.personOf(userId);
      return {
        userId,
        kind,
        name: person?.displayName ?? "Someone",
        avatarUrl: person?.avatarUrl ?? null,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
});

const shown = computed(() => participants.value.slice(0, 3));
const extra = computed(() => Math.max(0, participants.value.length - shown.value.length));

function joinAnd(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

const text = computed(() => {
  const list = participants.value;
  if (list.length === 0) return "";
  const kinds = new Set(list.map((person) => person.kind));
  const names = list.map((person) => person.name);
  const visibleNames = names.slice(0, 3);
  const extraCount = names.length - visibleNames.length;
  const nameList =
    extraCount > 0
      ? `${visibleNames.join(", ")} and ${extraCount} ${extraCount === 1 ? "other" : "others"}`
      : joinAnd(visibleNames);

  if (kinds.size === 1) {
    const verb = list[0]?.kind === "typing" ? "typing" : "recording";
    return `${nameList} ${list.length === 1 ? "is" : "are"} ${verb}`;
  }

  const phrases = list
    .slice(0, 3)
    .map((person) => `${person.name} is ${person.kind === "typing" ? "typing" : "recording"}`);
  const tail =
    extraCount > 0
      ? ` and ${extraCount} ${extraCount === 1 ? "other is" : "others are"} active`
      : "";
  return `${phrases.join(", ")}${tail}`;
});
</script>

<template>
  <div v-if="participants.length > 0" class="activity" role="status">
    <span class="activity__people" aria-hidden="true">
      <span v-for="person in shown" :key="person.userId" class="activity__person">
        <Avatar :url="person.avatarUrl" :name="person.name" :size="22" />
        <span
          v-if="person.kind === 'typing'"
          class="activity__badge activity__badge--typing"
        >
          <i></i><i></i><i></i>
        </span>
        <span v-else class="activity__badge activity__badge--recording">
          <Icon name="mic" :size="9" />
        </span>
      </span>
      <span v-if="extra > 0" class="activity__extra">+{{ extra }}</span>
    </span>
    <span class="activity__text">{{ text }}</span>
  </div>
</template>

<style scoped>
.activity {
  display: flex;
  gap: 8px;
  align-items: center;
  min-width: 0;
  margin-bottom: 6px;
  color: var(--text-2);
  font-size: var(--fs-12);
}

.activity__people {
  display: inline-flex;
  flex: none;
  gap: 3px;
  align-items: center;
}

.activity__person {
  position: relative;
  display: inline-flex;
}

.activity__badge {
  position: absolute;
  right: -2px;
  bottom: -2px;
  display: inline-flex;
  gap: 1px;
  align-items: center;
  justify-content: center;
  min-width: 13px;
  height: 13px;
  padding: 0 2px;
  border: 1px solid var(--surface-1);
  border-radius: var(--radius-pill);
  background: var(--surface-2);
  line-height: 1;
}

.activity__badge--typing i {
  width: 2px;
  height: 2px;
  border-radius: var(--radius-pill);
  background: var(--text-2);
  animation: activity-bounce 1.2s infinite ease-in-out;
}

.activity__badge--typing i:nth-child(2) {
  animation-delay: 0.15s;
}

.activity__badge--typing i:nth-child(3) {
  animation-delay: 0.3s;
}

.activity__badge--recording {
  color: var(--text);
}

.activity__extra {
  padding: 1px 5px;
  border: 1px solid var(--line);
  border-radius: var(--radius-pill);
  font-size: var(--fs-11);
  font-variant-numeric: tabular-nums;
  color: var(--text-2);
}

.activity__text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}

@keyframes activity-bounce {
  0%,
  60%,
  100% {
    transform: translateY(0);
    opacity: 0.55;
  }
  30% {
    transform: translateY(-2px);
    opacity: 1;
  }
}

@media (prefers-reduced-motion: reduce) {
  .activity__badge--typing i {
    animation: none;
  }
}
</style>
