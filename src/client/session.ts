/**
 * The signed-in user, their preferences and the calls that change them
 * (`FR-2`, `FR-4`, `FR-5`, `FR-6`, `FR-33`, `FR-39`).
 *
 * One module-level store: the router guard, the shell, the settings page and the
 * directory all read the same `me`. `GET /api/me` returns
 * `{user: PublicUser & {isAdmin}, preferences}`; `PATCH /api/me` takes any subset
 * of the profile and preference fields and answers with the same shape.
 */
import { computed, readonly, ref } from "vue";
import type {
  PublicUser,
  ThemeMode,
  TranscriptMode,
  UserPreferences,
} from "../shared/types";
import { ApiError, request } from "./api";
import { HANDLE_STORAGE_KEY } from "./theme/mode";
import { useTheme } from "./theme/useTheme";

export interface MeUser extends PublicUser {
  isAdmin: boolean;
  /** True until the first-run profile step is finished (`FR-42`). */
  needsProfile: boolean;
}

/** Account-level media choices (`POST /api/me/media-preferences`). */
export interface MediaPreferences {
  /** Saved TTS voice id; null means the provider's default. */
  ttsVoice: string | null;
  /** Voice-note autoplay; on unless the account says otherwise. */
  autoplayVoice: boolean;
}

export interface Me {
  user: MeUser;
  preferences: UserPreferences;
  media: MediaPreferences;
}

export type SessionStatus = "unknown" | "loading" | "signed-in" | "signed-out" | "error";

/** Everything `PATCH /api/me` accepts (`statusText: null` clears it). */
export interface ProfilePatch {
  displayName?: string;
  statusText?: string | null;
  theme?: string;
  themeMode?: ThemeMode;
  transcriptMode?: TranscriptMode;
}

const me = ref<Me | null>(null);
const status = ref<SessionStatus>("unknown");
const error = ref<string | null>(null);

const DEFAULT_PREFERENCES: UserPreferences = {
  theme: "dark",
  themeMode: "system",
  transcriptMode: "on-play",
};

export const DEFAULT_MEDIA_PREFERENCES: MediaPreferences = {
  ttsVoice: null,
  autoplayVoice: true,
};

function mediaFromRaw(raw: unknown): MediaPreferences | null {
  if (typeof raw !== "object" || raw === null) return null;
  const payload = raw as Record<string, unknown>;
  const nested =
    (typeof payload.mediaPreferences === "object" && payload.mediaPreferences !== null
      ? payload.mediaPreferences
      : typeof payload.media_preferences === "object" && payload.media_preferences !== null
        ? payload.media_preferences
        : typeof payload.media === "object" && payload.media !== null
          ? payload.media
          : null) as Record<string, unknown> | null;
  const record = nested ?? payload;
  const hasTts = "ttsVoice" in record || "tts_voice" in record;
  const hasAutoplay = "autoplayVoice" in record || "autoplay_voice" in record;
  if (!hasTts && !hasAutoplay) return null;
  const tts = record.ttsVoice ?? record.tts_voice;
  const autoplay = record.autoplayVoice ?? record.autoplay_voice;
  return {
    ttsVoice: typeof tts === "string" && tts !== "" ? tts : null,
    autoplayVoice: typeof autoplay === "boolean" ? autoplay : DEFAULT_MEDIA_PREFERENCES.autoplayVoice,
  };
}

function normalisePreferences(raw: unknown): UserPreferences {
  const candidate = raw as Partial<UserPreferences> | undefined;
  return {
    theme: typeof candidate?.theme === "string" && candidate.theme !== "" ? candidate.theme : DEFAULT_PREFERENCES.theme,
    themeMode:
      candidate?.themeMode === "light" || candidate?.themeMode === "dark" || candidate?.themeMode === "system"
        ? candidate.themeMode
        : DEFAULT_PREFERENCES.themeMode,
    transcriptMode:
      candidate?.transcriptMode === "on-play" ||
      candidate?.transcriptMode === "below" ||
      candidate?.transcriptMode === "hidden"
        ? candidate.transcriptMode
        : DEFAULT_PREFERENCES.transcriptMode,
  };
}

/**
 * Reads `{user}` (`GET/PATCH /api/me`, login, invite accept), whose profile
 * carries `preferences`; also accepts a flat object, so a partial AUTH landing
 * cannot blank the whole shell.
 */
function normaliseMe(
  raw: unknown,
  fallbackMedia: MediaPreferences = DEFAULT_MEDIA_PREFERENCES,
): Me | null {
  const payload = raw as { user?: unknown; preferences?: unknown } & Record<string, unknown>;
  const user = (payload.user ?? payload) as
    | (Partial<MeUser> & { preferences?: unknown })
    | null;
  if (!user || typeof user.id !== "number" || typeof user.handle !== "string") return null;
  return {
    user: {
      id: user.id,
      handle: user.handle,
      displayName: typeof user.displayName === "string" ? user.displayName : user.handle,
      avatarUrl: typeof user.avatarUrl === "string" ? user.avatarUrl : null,
      statusText: typeof user.statusText === "string" ? user.statusText : null,
      presence: user.presence === "online" || user.presence === "away" ? user.presence : "offline",
      lastSeenAt: typeof user.lastSeenAt === "number" ? user.lastSeenAt : null,
      isAdmin: user.isAdmin === true,
      needsProfile: user.needsProfile === true,
    },
    preferences: normalisePreferences(payload.preferences ?? user.preferences ?? payload),
    media:
      mediaFromRaw(payload) ??
      mediaFromRaw(user) ??
      mediaFromRaw((user as Record<string, unknown>).preferences) ??
      fallbackMedia,
  };
}

/** Applies the account's saved theme, which wins over the device cache (`FR-33`). */
function applyAccountTheme(preferences: UserPreferences): void {
  useTheme().setFromAccount(preferences.theme, preferences.themeMode);
}

function mergePreferences(next: UserPreferences): void {
  if (!me.value) return;
  me.value = { ...me.value, preferences: next };
  applyAccountTheme(next);
}

export function useSession() {
  const signedIn = computed(() => status.value === "signed-in" && me.value !== null);

  /** Loads `GET /api/me` once; `force` re-probes (retry button, after login). */
  async function load(options: { force?: boolean } = {}): Promise<void> {
    if (!options.force && status.value !== "unknown" && status.value !== "error") return;
    status.value = "loading";
    error.value = null;
    try {
      const raw = await request<unknown>("/api/me", { allowUnauthorized: true });
      const next = normaliseMe(raw);
      if (!next) throw new ApiError(500, "unexpected_response", "The server sent an unexpected profile.");
      // The profile route predates media preferences; the read half is separate.
      try {
        const mediaRaw = await request<unknown>("/api/me/media-preferences");
        const media = mediaFromRaw(mediaRaw);
        if (media !== null) next.media = media;
      } catch {
        // Keep the defaults; chat still works when this route is unavailable.
      }
      me.value = next;
      status.value = "signed-in";
      applyAccountTheme(next.preferences);
    } catch (cause) {
      me.value = null;
      if (cause instanceof ApiError && cause.status === 401) {
        status.value = "signed-out";
      } else {
        status.value = "error";
        // The server's own message ("Not found", "Internal server error") is not
        // useful copy; the network-tab detail stays in the console.
        error.value =
          cause instanceof ApiError && cause.status > 0
            ? "BrownTown couldn't load your account. Try again."
            : cause instanceof Error
              ? cause.message
              : "Can't load your profile.";
        console.warn("Session probe failed.", cause);
      }
    }
  }

  /** Clears local session state without calling the server. */
  function clear(): void {
    me.value = null;
    status.value = "signed-out";
    error.value = null;
  }

  async function signIn(handle: string, password: string): Promise<void> {
    await request<unknown>("/api/auth/login", {
      method: "POST",
      json: { handle, password },
      allowUnauthorized: true,
    });
    if (typeof localStorage !== "undefined") localStorage.setItem(HANDLE_STORAGE_KEY, handle);
    await load({ force: true });
  }

  async function signOut(): Promise<void> {
    try {
      await request<unknown>("/api/auth/logout", { method: "POST", allowUnauthorized: true });
    } catch (cause) {
      // A 401 means the session is already gone; anything else is worth surfacing.
      if (!(cause instanceof ApiError && cause.status === 401)) throw cause;
    }
    clear();
  }

  /** Saves profile and preference fields; answers with the updated profile. */
  async function patch(patchBody: ProfilePatch): Promise<void> {
    const raw = await request<unknown>("/api/me", { method: "PATCH", json: patchBody });
    const next = normaliseMe(raw, me.value?.media ?? DEFAULT_MEDIA_PREFERENCES);
    if (next) {
      me.value = next;
      applyAccountTheme(next.preferences);
      return;
    }
    if (!me.value) return;
    // A server that answers 204: keep the local copy in step with what was sent.
    me.value = {
      user: {
        ...me.value.user,
        displayName: patchBody.displayName ?? me.value.user.displayName,
        statusText:
          patchBody.statusText === undefined ? me.value.user.statusText : patchBody.statusText,
      },
      preferences: {
        theme: patchBody.theme ?? me.value.preferences.theme,
        themeMode: patchBody.themeMode ?? me.value.preferences.themeMode,
        transcriptMode: patchBody.transcriptMode ?? me.value.preferences.transcriptMode,
      },
      media: me.value.media,
    };
    applyAccountTheme(me.value.preferences);
  }

  /** Saves one preference locally and on the account when signed in. */
  async function savePreferences(next: Partial<UserPreferences>): Promise<void> {
    if (!me.value) return;
    const merged = { ...me.value.preferences, ...next };
    mergePreferences(merged);
    await patch(next);
  }

  /** Saves a media preference; the local copy is optimistic and rolls back on failure. */
  async function saveMediaPreferences(next: Partial<MediaPreferences>): Promise<void> {
    if (!me.value) return;
    const previous = me.value.media;
    const merged = { ...previous, ...next };
    me.value = { ...me.value, media: merged };
    try {
      const raw = await request<unknown>("/api/me/media-preferences", {
        method: "POST",
        json: next,
      });
      const fromServer = mediaFromRaw(raw);
      if (fromServer !== null && me.value !== null) {
        me.value = { ...me.value, media: { ...merged, ...fromServer } };
      }
    } catch (cause) {
      if (me.value !== null) me.value = { ...me.value, media: previous };
      throw cause;
    }
  }

  /** Uploads an avatar (already cropped square by the caller, `FR-5`). */
  async function uploadAvatar(file: Blob): Promise<void> {
    const form = new FormData();
    form.append("avatar", file, "avatar.webp");
    const raw = await request<unknown>("/api/me/avatar", { method: "POST", form });
    const next = normaliseMe(raw);
    if (next) {
      me.value = next;
      return;
    }
    const avatarUrl = (raw as { avatarUrl?: unknown } | undefined)?.avatarUrl;
    if (me.value && typeof avatarUrl === "string") {
      me.value = { ...me.value, user: { ...me.value.user, avatarUrl } };
    }
  }

  /** Marks the first-run profile step done (`FR-42`); the guard stops redirecting. */
  async function completeOnboarding(): Promise<void> {
    await request<unknown>("/api/me/onboarded", { method: "POST" });
    if (me.value) {
      me.value = {
        ...me.value,
        user: { ...me.value.user, needsProfile: false },
      };
    }
  }

  /** Changes the signed-in account's handle (`FR-43`); errors carry their code. */
  async function changeHandle(handle: string): Promise<void> {
    const raw = await request<unknown>("/api/me/handle", {
      method: "POST",
      json: { handle },
    });
    const next = normaliseMe(raw);
    if (next) {
      me.value = next;
      applyAccountTheme(next.preferences);
    } else {
      const payload = raw as { user?: Partial<MeUser> } | undefined;
      if (me.value && payload?.user && typeof payload.user.handle === "string") {
        me.value = {
          ...me.value,
          user: { ...me.value.user, ...payload.user },
        };
      }
    }
    if (me.value && typeof localStorage !== "undefined") {
      localStorage.setItem(HANDLE_STORAGE_KEY, me.value.user.handle);
    }
  }

  return {
    me: readonly(me),
    status: readonly(status),
    error: readonly(error),
    signedIn,
    needsProfile: computed(() => me.value?.user.needsProfile === true),
    load,
    clear,
    signIn,
    signOut,
    patch,
    savePreferences,
    saveMediaPreferences,
    uploadAvatar,
    completeOnboarding,
    changeHandle,
  };
}
