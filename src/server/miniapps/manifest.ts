/**
 * Mini-app manifest validation (`FR-64`, `docs/09-miniapps.md` §3, §14.2).
 *
 * Strict zod schema: unknown fields are rejected, sizes are bounded, paths are
 * relative to the bundle root and can never escape it. Defaults (`maxStake=20`,
 * `maxPayout=0`) are materialised on the returned object so every consumer sees
 * the same effective limits.
 */
import { z } from "zod";
import type { MiniAppManifest, MiniAppPermission } from "../../shared/types.js";

export const MINIAPP_ID_PATTERN = /^[a-z0-9][a-z0-9-]{1,31}$/;

export const MINIAPP_PERMISSIONS = [
  "members",
  "stake",
  "settle",
  "storage",
  "state",
  "attach",
] as const satisfies readonly MiniAppPermission[];

const permissionSchema = z.enum(MINIAPP_PERMISSIONS);

const SEMVERISH = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

/** A bundle-relative path: no absolute roots, drive letters, `..`, or controls. */
export function isSafeBundlePath(value: string): boolean {
  if (value.length === 0 || value.length > 200) return false;
  if (value.includes("\0") || value.includes("\\")) return false;
  if (value.startsWith("/")) return false;
  if (/^[A-Za-z]:/.test(value)) return false;
  const parts = value.split("/");
  for (const part of parts) {
    if (part === "" || part === "." || part === "..") return false;
  }
  return true;
}

const entrySchema = z
  .string()
  .min(1)
  .max(200)
  .refine(isSafeBundlePath, "entry must be a relative path inside the bundle")
  .refine(
    (value) => /\.(?:html|htm)$/i.test(value),
    "entry must be an .html file",
  );

const iconSchema = z
  .string()
  .min(1)
  .max(200)
  .refine(isSafeBundlePath, "icon must be a relative path inside the bundle")
  .refine(
    (value) => /\.(?:png|svg|webp)$/i.test(value),
    "icon must be a .png, .svg or .webp file",
  );

const playersSchema = z
  .strictObject({
    min: z.number().int().min(1).max(10),
    max: z.number().int().min(1).max(10),
  })
  .refine((value) => value.min <= value.max, "players.min must be <= players.max");

const manifestSchema = z.strictObject({
  id: z.string().regex(MINIAPP_ID_PATTERN, "id must match ^[a-z0-9][a-z0-9-]{1,31}$"),
  name: z.string().min(1).max(40),
  version: z.string().regex(SEMVERISH, "version must be a semver-ish x.y.z string"),
  description: z.string().max(160).optional(),
  entry: entrySchema,
  icon: iconSchema.optional(),
  players: playersSchema,
  permissions: z
    .array(permissionSchema)
    .max(MINIAPP_PERMISSIONS.length)
    .refine((value) => new Set(value).size === value.length, "permissions must be unique"),
  maxStake: z.number().int().min(0).max(50).optional(),
  maxPayout: z.number().int().min(0).max(100_000).optional(),
});

export interface NormalizedManifest extends MiniAppManifest {
  maxStake: number;
  maxPayout: number;
}

/** Validates a parsed `manifest.json` value and applies documented defaults. */
export function parseManifest(value: unknown): NormalizedManifest {
  const parsed = manifestSchema.parse(value);
  return {
    ...parsed,
    maxStake: parsed.maxStake ?? 20,
    maxPayout: parsed.maxPayout ?? 0,
  };
}
