/**
 * What `AppShell` gives its panes (`FR-32`): which pane is on screen at the
 * narrow breakpoint, and the actions that move between them. CHAT-UI's
 * conversation pane calls `useShell()?.show("thread")` when a conversation is
 * opened; the shell itself owns the back affordance.
 */
import { inject, type InjectionKey, type Ref } from "vue";

export type ShellPane = "nav" | "thread" | "aside";

export interface ShellApi {
  /** The pane shown at the narrow breakpoint. */
  readonly pane: Readonly<Ref<ShellPane>>;
  /** True at or below 900 px. */
  readonly narrow: Readonly<Ref<boolean>>;
  /** Whether the desktop details column is open. */
  readonly asideOpen: Readonly<Ref<boolean>>;
  show(pane: ShellPane): void;
  back(): void;
  toggleAside(): void;
}

export const SHELL_KEY: InjectionKey<ShellApi> = Symbol("brownTown.shell");

/** The shell's controls, or `null` outside `AppShell`. */
export function useShell(): ShellApi | null {
  return inject(SHELL_KEY, null);
}
