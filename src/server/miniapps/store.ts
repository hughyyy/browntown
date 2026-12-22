/**
 * Mini-app bundle storage (`FR-65`, `docs/09-miniapps.md` §3, §4).
 *
 * Archives are read with `fflate.unzipSync` in two passes: the first pass
 * inspects every central-directory entry (path, type, size) without inflating
 * anything, so an oversize bomb or symlink is refused before memory is spent;
 * the second pass inflates only the already-validated entries.
 *
 * Installed uploads live under `<uploads>/<id>/`; built-ins are discovered under
 * `<repo>/miniapps/<id>/` (or `MINIAPPS_DIR`). Upload root defaults to the
 * sibling `miniapps` directory of `MEDIA_DIR`.
 */
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { unzipSync, type UnzipFileInfo } from "fflate";
import { AppError } from "../errors.js";
import { parseManifest, type NormalizedManifest } from "./manifest.js";

/** Uncompressed archive limits (`docs/09-miniapps.md` §3). */
export const MAX_BUNDLE_BYTES = 2 * 1024 * 1024;
export const MAX_BUNDLE_FILES = 50;

export const ALLOWED_EXTENSIONS: Record<string, true> = {
  ".html": true,
  ".js": true,
  ".mjs": true,
  ".css": true,
  ".json": true,
  ".svg": true,
  ".png": true,
  ".jpg": true,
  ".webp": true,
  ".woff2": true,
  ".txt": true,
};

export interface PreparedBundle {
  manifest: NormalizedManifest;
  files: Map<string, Uint8Array>;
  uncompressedBytes: number;
}

function bundleError(message: string, code = "invalid_bundle"): AppError {
  return new AppError(code, message, 400);
}

/** Validates one zip entry path; returns the path without a trailing slash. */
function cleanEntryName(raw: string, isDirectory: boolean): string {
  const name = isDirectory && raw.endsWith("/") ? raw.slice(0, -1) : raw;
  if (name.length === 0 || name.length > 200) {
    throw bundleError("Bundle contains an empty or over-long path");
  }
  if (name.includes("\0") || name.includes("\\")) {
    throw bundleError("Bundle contains a forbidden path character");
  }
  if (name.startsWith("/") || /^[A-Za-z]:/.test(name)) {
    throw bundleError("Bundle contains an absolute path");
  }
  const parts = name.split("/");
  for (const part of parts) {
    if (part === "" || part === "." || part === "..") {
      throw bundleError("Bundle contains a path traversal segment");
    }
  }
  return name;
}

function isDirectoryEntry(info: UnzipFileInfo): boolean {
  const mode = (info.attrs >>> 16) & 0o170000;
  return info.name.endsWith("/") || mode === 0o040000;
}

function isSymlinkEntry(info: UnzipFileInfo): boolean {
  const mode = (info.attrs >>> 16) & 0o170000;
  return mode === 0o120000;
}

/**
 * Validates a zip archive and returns its manifest plus file bytes. Nothing is
 * written to disk here; the caller decides whether replacement is allowed.
 */
export function prepareBundle(buffer: Buffer): PreparedBundle {
  if (buffer.length === 0) throw bundleError("The bundle is empty");
  if (buffer.length > MAX_BUNDLE_BYTES + 64 * 1024) {
    // A valid ≤2 MB uncompressed archive cannot be meaningfully larger than
    // this once headers are added, and this stops a huge compressed upload
    // before the central directory is parsed.
    throw bundleError("Bundle archive is too large");
  }

  const entries = new Map<string, UnzipFileInfo>();
  let fileCount = 0;
  let declaredBytes = 0;

  try {
    unzipSync(buffer, {
      filter: (info) => {
        const directory = isDirectoryEntry(info);
        if (isSymlinkEntry(info)) {
          throw bundleError("Bundle contains a symlink");
        }
        const name = cleanEntryName(info.name, directory);
        if (directory) return false;
        if (info.name.endsWith("/")) return false;
        fileCount += 1;
        if (fileCount > MAX_BUNDLE_FILES) {
          throw bundleError(`Bundle may contain at most ${MAX_BUNDLE_FILES} files`);
        }
        declaredBytes += info.originalSize;
        if (declaredBytes > MAX_BUNDLE_BYTES) {
          throw bundleError("Bundle exceeds 2 MB uncompressed");
        }
        const ext = extname(name).toLowerCase();
        if (ALLOWED_EXTENSIONS[ext] !== true) {
          throw bundleError(`File type not allowed: ${ext || name}`);
        }
        if (entries.has(name)) throw bundleError(`Duplicate bundle entry: ${name}`);
        entries.set(name, info);
        // Never inflate during the inspection pass.
        return false;
      },
    });
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw bundleError("The bundle is not a valid zip archive");
  }

  const manifestInfo = entries.get("manifest.json");
  if (manifestInfo === undefined) {
    throw bundleError("Bundle has no manifest.json at its root");
  }

  let inflated: Record<string, Uint8Array>;
  try {
    inflated = unzipSync(buffer, {
      filter: (info) => entries.has(info.name),
    });
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw bundleError("The bundle could not be extracted");
  }

  const files = new Map<string, Uint8Array>();
  let actualBytes = 0;
  for (const [name, data] of Object.entries(inflated)) {
    if (!entries.has(name)) continue;
    actualBytes += data.length;
    if (actualBytes > MAX_BUNDLE_BYTES) {
      throw bundleError("Bundle exceeds 2 MB uncompressed");
    }
    files.set(name, data);
  }
  if (files.size === 0 || !files.has("manifest.json")) {
    throw bundleError("Bundle extraction produced no files");
  }

  let rawManifest: unknown;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(files.get("manifest.json"));
    if (text.length > 16 * 1024) throw bundleError("manifest.json is too large");
    rawManifest = JSON.parse(text);
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw bundleError("manifest.json is not valid JSON");
  }

  const manifest = parseManifest(rawManifest);
  if (!files.has(manifest.entry)) {
    throw bundleError(`Manifest entry file is missing: ${manifest.entry}`);
  }
  if (manifest.icon !== undefined && !files.has(manifest.icon)) {
    throw bundleError(`Manifest icon file is missing: ${manifest.icon}`);
  }

  return { manifest, files, uncompressedBytes: actualBytes };
}

/** Writes a prepared bundle to `<uploadDir>/<id>/`, replacing any old copy. */
export function writeBundle(uploadDir: string, bundle: PreparedBundle): string {
  const root = resolve(uploadDir);
  mkdirSync(root, { recursive: true });
  const target = join(root, bundle.manifest.id);
  const temp = join(root, `.tmp-${bundle.manifest.id}-${randomBytes(6).toString("hex")}`);
  try {
    mkdirSync(temp, { recursive: true });
    for (const [name, data] of bundle.files) {
      const destination = resolve(temp, name);
      if (!destination.startsWith(resolve(temp) + "/")) {
        throw bundleError("Bundle contains a path traversal segment");
      }
      mkdirSync(dirname(destination), { recursive: true });
      writeFileSync(destination, data);
    }
    rmSync(target, { recursive: true, force: true });
    renameSync(temp, target);
    return target;
  } catch (error) {
    rmSync(temp, { recursive: true, force: true });
    throw error;
  }
}

/** Removes an uploaded app directory; missing is fine. */
export function removeBundle(uploadDir: string, id: string): void {
  rmSync(join(resolve(uploadDir), id), { recursive: true, force: true });
}

/** Repo `miniapps/` resolved the same way from `src/server` and `dist/server`. */
export function resolveBuiltinDir(): string {
  const fromEnv = process.env.MINIAPPS_DIR?.trim();
  if (fromEnv !== undefined && fromEnv !== "") return resolve(fromEnv);
  const candidates = [
    fileURLToPath(new URL("../../../miniapps/", import.meta.url)),
    fileURLToPath(new URL("../../miniapps/", import.meta.url)),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return resolve(candidate);
  }
  return resolve(candidates[0]!);
}

/** Upload root: `MINIAPPS_UPLOAD_DIR` or `dirname(mediaDir)/miniapps`. */
export function resolveUploadDir(mediaDir: string): string {
  const fromEnv = process.env.MINIAPPS_UPLOAD_DIR?.trim();
  if (fromEnv !== undefined && fromEnv !== "") return resolve(fromEnv);
  return resolve(dirname(resolve(mediaDir)), "miniapps");
}

/** Lists built-in app directories that have a manifest file. */
export function listBuiltinDirs(root: string): { id: string; manifestPath: string }[] {
  if (!existsSync(root)) return [];
  const result: { id: string; manifestPath: string }[] = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith("_") || entry.name.startsWith(".")) continue;
    const manifestPath = join(root, entry.name, "manifest.json");
    if (!existsSync(manifestPath)) continue;
    result.push({ id: entry.name, manifestPath });
  }
  result.sort((a, b) => a.id.localeCompare(b.id));
  return result;
}

/** Reads and validates one built-in manifest. Exposed for the loader/tests. */
export function readBuiltinManifest(manifestPath: string): NormalizedManifest {
  const raw = JSON.parse(readFileSync(manifestPath, "utf8")) as unknown;
  return parseManifest(raw);
}
