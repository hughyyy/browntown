/**
 * GIF search behind an adapter (`D-27`, FR-18).
 *
 * The product decision is Klipy; the interface is not Klipy-shaped, so another
 * provider can be dropped in without touching the route or the composer. The
 * API key stays here — `GET /api/gifs/search` never echoes it, and the request
 * to Klipy is made from the server because `D-27` says so.
 *
 * Klipy's current integration requirements (docs.klipy.com/integration-
 * requirements, read 2026-12-14) ask for API calls and media loads to come from
 * the client and forbid partner-operated caches of its media. This adapter does
 * the first differently by product decision and does not do the second at all:
 * `url` and `previewUrl` are Klipy's `static.klipy.com` URLs, passed through
 * unchanged so the browser loads them directly (which is also why the app's
 * `img-src` CSP needs those hosts — see the stream report).
 *
 * Results are cached for five minutes in memory: a typed-over query must not
 * turn into one API call per keystroke.
 */
import { z } from "zod";
import { AppError } from "../errors.js";

/** One result the composer can render and then send as a GIF. */
export interface GifItem {
  id: string;
  title: string;
  /** Klipy's direct media URL; the client loads it and may mirror it on send. */
  url: string;
  /** Smaller variant for the picker grid; falls back to `url`. */
  previewUrl: string;
  width: number;
  height: number;
  provider: "klipy";
}

/** Attribution Klipy requires wherever its content is shown. */
export interface GifAttribution {
  provider: "klipy";
  /** Required placeholder text for the search input. */
  searchPlaceholder: string;
  poweredBy: string;
}

export interface GifPage {
  items: GifItem[];
  /** Opaque cursor for the next page, or null at the end. */
  next: string | null;
  attribution: GifAttribution;
}

export interface GifProvider {
  search(query: string, cursor?: string | null): Promise<GifPage>;
  trending(cursor?: string | null): Promise<GifPage>;
}

/** The slice of `fetch` this adapter needs; a test replaces it. */
export type Fetcher = (input: string, init?: RequestInit) => Promise<Response>;

export interface KlipyOptions {
  /** `KLIPY_API_KEY`; null disables the endpoints with a clear 503. */
  apiKey: string | null;
  fetcher?: Fetcher;
  /** Injectable clock for the cache TTL. */
  now?: () => number;
}

const API_ORIGIN = "https://api.klipy.com";
const CACHE_TTL_MS = 5 * 60_000;
const REQUEST_TIMEOUT_MS = 5_000;
const PAGE_LIMIT = 24;
const CACHE_MAX_ENTRIES = 200;

const KLIPY_ATTRIBUTION: GifAttribution = {
  provider: "klipy",
  searchPlaceholder: "Search KLIPY",
  poweredBy: "Powered by KLIPY",
};

const mediaFormatSchema = z.object({
  url: z.string().startsWith("https://"),
  dims: z.array(z.number()).min(2).optional(),
  size: z.number().optional(),
  duration: z.number().optional(),
});

const klipyResultSchema = z.object({
  id: z.union([z.string(), z.number()]),
  title: z.string().nullish(),
  content_description: z.string().nullish(),
  media_formats: z.record(z.string(), mediaFormatSchema).default({}),
});

const klipyPageSchema = z.object({
  results: z.array(klipyResultSchema).default([]),
  next: z.union([z.string(), z.number()]).nullish(),
});

type MediaFormat = z.infer<typeof mediaFormatSchema>;

/** Preference order for the GIF itself, then for the picker thumbnail. */
const MAIN_FORMATS = ["gif", "mediumgif", "webp", "tinygif"] as const;
const PREVIEW_FORMATS = ["tinygif", "tinywebp", "nanogif", "nanowebp"] as const;

function firstFormat(
  formats: Record<string, MediaFormat>,
  order: readonly string[],
): MediaFormat | undefined {
  for (const name of order) {
    const format = formats[name];
    if (format !== undefined) return format;
  }
  return Object.values(formats)[0];
}

function toItem(result: z.infer<typeof klipyResultSchema>): GifItem | null {
  const main = firstFormat(result.media_formats, MAIN_FORMATS);
  if (main === undefined) return null;
  const preview = firstFormat(result.media_formats, PREVIEW_FORMATS) ?? main;
  const [width, height] = main.dims ?? preview.dims ?? [0, 0];
  return {
    id: String(result.id),
    title: result.title ?? result.content_description ?? "",
    url: main.url,
    previewUrl: preview.url,
    width: width ?? 0,
    height: height ?? 0,
    provider: "klipy",
  };
}

/**
 * Klipy behind `GifProvider`. Without a key every call answers the same 503 the
 * route sends, so a missing `KLIPY_API_KEY` is a configuration message and
 * never a blank picker.
 */
export function createKlipyProvider(options: KlipyOptions): GifProvider {
  const apiKey = options.apiKey;
  const fetcher: Fetcher = options.fetcher ?? ((input, init) => globalThis.fetch(input, init));
  const now = options.now ?? Date.now;
  const cache = new Map<string, { storedAt: number; page: GifPage }>();

  if (apiKey === null) {
    const unavailable = (): Promise<GifPage> =>
      Promise.reject(
        new AppError("gif_search_unavailable", "GIF search is not configured", 503),
      );
    return { search: unavailable, trending: unavailable };
  }

  const readCache = (key: string): GifPage | null => {
    const entry = cache.get(key);
    if (entry === undefined) return null;
    if (now() - entry.storedAt > CACHE_TTL_MS) {
      cache.delete(key);
      return null;
    }
    return entry.page;
  };

  const writeCache = (key: string, page: GifPage): void => {
    if (cache.size >= CACHE_MAX_ENTRIES) {
      const oldest = cache.keys().next();
      if (!oldest.done) cache.delete(oldest.value);
    }
    cache.set(key, { storedAt: now(), page });
  };

  const request = async (
    mode: "search" | "trending",
    query: string,
    cursor: string | null | undefined,
  ): Promise<GifPage> => {
    const cacheKey = `${mode}:${mode === "search" ? query : ""}:${cursor ?? ""}`;
    const cached = readCache(cacheKey);
    if (cached !== null) return cached;

    const url = new URL(mode === "search" ? "/v2/search" : "/v2/featured", API_ORIGIN);
    url.searchParams.set("key", apiKey);
    if (mode === "search") url.searchParams.set("q", query);
    if (typeof cursor === "string" && cursor !== "") url.searchParams.set("pos", cursor);
    url.searchParams.set("limit", String(PAGE_LIMIT));
    url.searchParams.set("media_filter", "gif,tinygif,webp,tinywebp");
    url.searchParams.set("contentfilter", "medium");

    const unavailable = (): AppError =>
      new AppError("gif_search_unavailable", "GIF search is unavailable right now", 503);

    let response: Response;
    try {
      response = await fetcher(url.href, {
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        headers: { accept: "application/json" },
      });
    } catch {
      throw unavailable();
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw unavailable();
    }

    let parsed: unknown;
    try {
      parsed = await response.json();
    } catch {
      throw unavailable();
    }
    const page = klipyPageSchema.safeParse(parsed);
    if (!page.success) throw unavailable();

    const items = page.data.results
      .map(toItem)
      .filter((item): item is GifItem => item !== null);
    const next =
      typeof page.data.next === "string" || typeof page.data.next === "number"
        ? String(page.data.next)
        : null;
    const result: GifPage = { items, next, attribution: KLIPY_ATTRIBUTION };
    writeCache(cacheKey, result);
    return result;
  };

  return {
    search(query: string, cursor?: string | null): Promise<GifPage> {
      return request("search", query, cursor);
    },
    trending(cursor?: string | null): Promise<GifPage> {
      return request("trending", "", cursor);
    },
  };
}
