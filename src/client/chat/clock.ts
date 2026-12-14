/**
 * One ticking clock for every time-dependent piece of the chat surface: typing
 * indicators expiring, the 10 s transcript reveal (`D-26`), relative stamps.
 * A Ref is shared so components do not each start an interval.
 */
import { onBeforeUnmount, onMounted, readonly, ref, type Ref } from "vue";

const nowMs = ref(Date.now());
let subscribers = 0;
let timer = 0;

function start(): void {
  if (timer !== 0) return;
  timer = window.setInterval(() => {
    nowMs.value = Date.now();
  }, 1_000);
}

function stop(): void {
  if (timer === 0) return;
  window.clearInterval(timer);
  timer = 0;
}

/** The shared minute-of-truth; mounted callers subscribe to its 1 s tick. */
export function useClock(): Readonly<Ref<number>> {
  onMounted(() => {
    nowMs.value = Date.now();
    subscribers += 1;
    start();
  });
  onBeforeUnmount(() => {
    subscribers = Math.max(0, subscribers - 1);
    if (subscribers === 0) stop();
  });
  return readonly(nowMs);
}
