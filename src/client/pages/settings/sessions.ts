/**
 * The signed-in user's sessions (`FR-39`), shared between the Sessions section
 * and the pairing dialog: approving a device (`FR-41`) adds a session, and the
 * list must show it without a reload.
 */
import { readonly, ref } from "vue";
import type { SessionInfo } from "../../../shared/types";
import { ApiError, request } from "../../api";

const sessions = ref<SessionInfo[]>([]);
const loading = ref(false);
const error = ref<string | null>(null);

export function useSessionList() {
  /** `GET /api/sessions`; safe to call from any signed-in screen. */
  async function refresh(): Promise<void> {
    loading.value = true;
    error.value = null;
    try {
      const payload = await request<{ sessions: SessionInfo[] }>("/api/sessions");
      sessions.value = payload.sessions;
    } catch (cause) {
      sessions.value = [];
      error.value =
        cause instanceof ApiError ? cause.message : "Your sessions could not be loaded.";
    } finally {
      loading.value = false;
    }
  }

  return {
    sessions: readonly(sessions),
    loading: readonly(loading),
    error: readonly(error),
    refresh,
  };
}
