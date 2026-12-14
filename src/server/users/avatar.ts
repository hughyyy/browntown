/**
 * Old avatar cleanup (`FR-5`). `MediaStore` has no delete by design — bytes are
 * retained for message media (`D-10`) — but a replaced avatar is product data
 * the user has replaced, so it goes. The path guard mirrors `openMedia`: a key
 * that would leave `MEDIA_DIR` is ignored rather than followed.
 */
import { unlink } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";

/** `202612/<uuid>.webp` → `202612/<uuid>.thumb.webp` (see `media/storage.ts`). */
export function avatarThumbKey(key: string): string {
  const extension = extname(key);
  if (extension === "") return `${key}.thumb`;
  return `${key.slice(0, -extension.length)}.thumb${extension}`;
}

/** Best-effort: a file that is already gone (or unreachable) is not an error. */
export async function deleteAvatarFiles(mediaDir: string, key: string): Promise<void> {
  const root = resolve(mediaDir);
  const targets = [key, avatarThumbKey(key)].map((relative) => resolve(root, relative));
  await Promise.allSettled(
    targets.map(async (path) => {
      if (path !== root && !path.startsWith(root + sep)) return;
      try {
        await unlink(path);
      } catch (error) {
        // Node's fs errors carry `code`; anything else is a real failure.
        if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") {
          return;
        }
        throw error;
      }
    }),
  );
}
