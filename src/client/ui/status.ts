/**
 * The single polite live region (`FR-34`). Screens that finish an action call
 * `announce()`; `App.vue` renders the one region that reads it.
 */
import { readonly, ref } from "vue";

const message = ref("");
/** Pending timer id; 0 is the idle value, and `clearTimeout(0)` is a no-op. */
let pending = 0;

export const statusMessage = readonly(message);

/** Announces `text` politely; repeating the same text still speaks it. */
export function announce(text: string): void {
  clearTimeout(pending);
  message.value = "";
  pending = window.setTimeout(() => {
    message.value = text;
    pending = 0;
  }, 30);
}
