/**
 * The browser-side GIF provider (`D-27` changed 2026-12-14, `FR-18`).
 *
 * Search now runs in the reader's browser against Klipy directly; the key comes
 * from `GET /api/config` (`{gifs:{provider,apiKey,baseUrl,imageHosts}}`) and is
 * only ever sent to Klipy. The request, response, preference order, fixed
 * attribution and five-minute cache mirror `src/server/gifs/provider.ts` while
 * the server route is retired. A missing key, an unreadable config or an
 * unsupported provider yields a service with no provider, so the picker can say
 * why instead of showing an empty grid.
 */
import { z } from "zod";
import { request } from "../api";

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

/** Why the picker has no provider; each maps to one sentence of copy. */
export type GifUnavailableReason = "unconfigured" | "config_unavailable" | "unsupported_provider";

export interface GifService {
  provider: GifProvider | null;
  reason: GifUnavailableReason | "ready";
  /** Hosts the server's CSP allows the preview images to come from. */
  imageHosts: readonly string[];
}

/** A failed Klipy call; the picker shows `message` and offers a retry. */
export class GifSearchError extends Error {
  readonly reason: "request_failed" | "invalid_response";

  constructor(reason: "request_failed" | "invalid_response", message: string) {
    super(message);
    this.name = "GifSearchError";
    this.reason = reason;
  }
}

export type GifFetcher = (input: string, init?: RequestInit) => Promise<Response>;

export interface KlipyOptions {
  apiKey: string;
  /** `https://api.klipy.com` unless the server config names another origin. */
  baseUrl?: string;
  fetcher?: GifFetcher;
  now?: () => number;
}

const DEFAULT_BASE_URL = "https://api.klipy.com";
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

function stripTrailingSlash(value: string): string {
  return value.replace(/\/+$/, "");
}

function abortAfter(ms: number): { signal: AbortSignal; done: () => void } {
  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => controller.abort(), ms);
  return { signal: controller.signal, done: () => globalThis.clearTimeout(timer) };
}

/** Klipy behind the same `GifProvider` interface the server used. */
export function createKlipyProvider(options: KlipyOptions): GifProvider {
  const apiKey = options.apiKey;
  const baseUrl = stripTrailingSlash(options.baseUrl ?? DEFAULT_BASE_URL);
  const fetcher: GifFetcher =
    options.fetcher ??
    ((input, init) =>
      fetch(input, {
        ...init,
        // The key identifies the app; no reader cookie goes to Klipy.
        credentials: "omit",
        referrerPolicy: "no-referrer",
      }));
  const now = options.now ?? Date.now;
  const cache = new Map<string, { storedAt: number; page: GifPage }>();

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

    const url = new URL(mode === "search" ? "/v2/search" : "/v2/featured", baseUrl);
    url.searchParams.set("key", apiKey);
    if (mode === "search") url.searchParams.set("q", query);
    if (typeof cursor === "string" && cursor !== "") url.searchParams.set("pos", cursor);
    url.searchParams.set("limit", String(PAGE_LIMIT));
    url.searchParams.set("media_filter", "gif,tinygif,webp,tinywebp");
    url.searchParams.set("contentfilter", "medium");

    const timeout = abortAfter(REQUEST_TIMEOUT_MS);
    let response: Response;
    try {
      response = await fetcher(url.href, {
        signal: timeout.signal,
        headers: { accept: "application/json" },
      });
    } catch {
      throw new GifSearchError("request_failed", "GIF search is unavailable right now.");
    } finally {
      timeout.done();
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new GifSearchError("request_failed", "GIF search is unavailable right now.");
    }

    let parsed: unknown;
    try {
      parsed = await response.json();
    } catch {
      throw new GifSearchError("invalid_response", "GIF search returned something unexpected.");
    }
    const page = klipyPageSchema.safeParse(parsed);
    if (!page.success) {
      throw new GifSearchError("invalid_response", "GIF search returned something unexpected.");
    }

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

/** The shape `GET /api/config` answers with; extra fields are tolerated. */
const configSchema = z
  .object({
    gifs: z
      .object({
        provider: z.string().optional(),
        apiKey: z.string().nullish(),
        baseUrl: z.string().nullish(),
        imageHosts: z.array(z.string()).optional(),
      })
      .optional(),
  })
  .passthrough();

function configBaseUrl(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined || raw === "") return DEFAULT_BASE_URL;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "https:") return null;
    return stripTrailingSlash(parsed.href);
  } catch {
    return null;
  }
}

let serviceRequest: Promise<GifService> | null = null;

async function readService(): Promise<GifService> {
  let raw: unknown;
  try {
    raw = await request<unknown>("/api/config", { allowUnauthorized: true });
  } catch {
    return { provider: null, reason: "config_unavailable", imageHosts: [] };
  }
  const parsed = configSchema.safeParse(raw);
  if (!parsed.success || parsed.data.gifs === undefined) {
    return { provider: null, reason: "config_unavailable", imageHosts: [] };
  }
  const gifs = parsed.data.gifs;
  const imageHosts = (gifs.imageHosts ?? []).filter((host) => host.trim() !== "");
  const provider = gifs.provider ?? "klipy";
  if (typeof gifs.apiKey !== "string" || gifs.apiKey === "") {
    return { provider: null, reason: "unconfigured", imageHosts };
  }
  if (provider !== "klipy") {
    return { provider: null, reason: "unsupported_provider", imageHosts };
  }
  const baseUrl = configBaseUrl(gifs.baseUrl);
  if (baseUrl === null) {
    return { provider: null, reason: "config_unavailable", imageHosts };
  }
  return {
    provider: createKlipyProvider({ apiKey: gifs.apiKey, baseUrl }),
    reason: "ready",
    imageHosts,
  };
}

/** Reads the config once; `force` re-reads (the picker's Retry). */
export function loadGifService(force = false): Promise<GifService> {
  if (serviceRequest === null || force) serviceRequest = readService();
  return serviceRequest;
}

/** True when `url` is one of the image hosts the server allows in `img-src`. */
export function isAllowedGifImageHost(url: string, imageHosts: readonly string[]): boolean {
  if (imageHosts.length === 0) return true;
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return false;
  }
  return imageHosts.some((entry) => {
    let allowed = entry.trim().toLowerCase().replace(/^\*?\./, "");
    if (allowed.includes("://")) {
      try {
        allowed = new URL(allowed).hostname;
      } catch {
        return false;
      }
    }
    return allowed !== "" && (host === allowed || host.endsWith(`.${allowed}`));
  });
}
