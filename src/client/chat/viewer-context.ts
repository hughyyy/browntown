/** Lets a GIF tile pause itself while the image viewer is open. */
import type { InjectionKey, Ref } from "vue";

export const VIEWER_OPEN: InjectionKey<Readonly<Ref<boolean>>> = Symbol("brownTown.viewerOpen");
