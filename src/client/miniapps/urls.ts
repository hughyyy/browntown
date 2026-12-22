/** Static asset and iframe URLs for one mini-app bundle. */
import type { MiniAppView } from "../../shared/types";

function cleanRelative(path: string): string {
  return path.replace(/^(\.\/|\/)+/, "");
}

export function miniAppAssetUrl(appId: string, path: string): string {
  const encodedPath = cleanRelative(path)
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
  return `/miniapps/${encodeURIComponent(appId)}/${encodedPath}`;
}

export function miniAppIconUrl(app: Pick<MiniAppView, "id" | "icon">): string | null {
  if (app.icon === null || app.icon.trim() === "") return null;
  return miniAppAssetUrl(app.id, app.icon);
}

export function miniAppEntryUrl(
  app: Pick<MiniAppView, "id" | "entry">,
  sessionId: number,
): string {
  return `${miniAppAssetUrl(app.id, app.entry)}?session=${encodeURIComponent(String(sessionId))}`;
}
