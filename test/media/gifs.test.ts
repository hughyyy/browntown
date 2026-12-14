/**
 * `GET /api/gifs/search` and the Klipy adapter (`FR-18`, `D-27`): the provider
 * is a seam, the key never appears in a response, and repeated queries are
 * cached for five minutes.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { AppError } from "../../src/server/errors.js";
import { createKlipyProvider } from "../../src/server/gifs/provider.js";
import { createHarness } from "./helpers.js";

const KLIPY_PAYLOAD = {
  locale: "en",
  results: [
    {
      id: "4551195970372378",
      title: "Man waving hello",
      content_description: "A man waves",
      media_formats: {
        gif: {
          url: "https://static.klipy.com/ii/d7/f3/p30ORxL1.gif",
          dims: [498, 498],
          size: 400_191,
        },
        tinygif: {
          url: "https://static.klipy.com/ii/d7/f3/p30ORxL1-tiny.gif",
          dims: [220, 220],
        },
      },
    },
    {
      id: 42,
      title: "No formats",
      media_formats: {},
    },
  ],
  next: "0.1234",
};

test("the adapter maps Klipy's response and caches it for five minutes", async () => {
  let calls = 0;
  let lastUrl = "";
  let clock = 1_000_000;
  const provider = createKlipyProvider({
    apiKey: "secret-key",
    now: () => clock,
    fetcher: (input) => {
      calls += 1;
      lastUrl = input;
      return Promise.resolve(
        new Response(JSON.stringify(KLIPY_PAYLOAD), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    },
  });

  const page = await provider.search("waving", "cursor-1");
  assert.equal(page.items.length, 1, "results without a media format are dropped");
  const [item] = page.items;
  assert.ok(item);
  assert.equal(item.id, "4551195970372378");
  assert.equal(item.title, "Man waving hello");
  assert.equal(item.url, "https://static.klipy.com/ii/d7/f3/p30ORxL1.gif");
  assert.equal(item.previewUrl, "https://static.klipy.com/ii/d7/f3/p30ORxL1-tiny.gif");
  assert.equal(item.width, 498);
  assert.equal(item.height, 498);
  assert.equal(page.next, "0.1234");
  assert.equal(page.attribution.searchPlaceholder, "Search KLIPY");

  const url = new URL(lastUrl);
  assert.equal(url.pathname, "/v2/search");
  assert.equal(url.searchParams.get("q"), "waving");
  assert.equal(url.searchParams.get("pos"), "cursor-1");
  assert.equal(url.searchParams.get("key"), "secret-key");

  await provider.search("waving", "cursor-1");
  assert.equal(calls, 1, "the second identical query is served from cache");

  clock += 5 * 60_000 + 1;
  await provider.search("waving", "cursor-1");
  assert.equal(calls, 2, "the entry expires after five minutes");

  await provider.trending();
  assert.equal(new URL(lastUrl).pathname, "/v2/featured");
});

test("without a key the provider answers a configurable 503", async () => {
  const provider = createKlipyProvider({ apiKey: null });
  await assert.rejects(
    provider.search("cat"),
    (error: unknown) =>
      error instanceof AppError && error.statusCode === 503 && error.code === "gif_search_unavailable",
  );
  await assert.rejects(provider.trending(), (error: unknown) => error instanceof AppError);
});

test("the search route reports 503 gif_search_unavailable when unconfigured", async (t) => {
  const h = await createHarness();
  t.after(() => h.close());
  const alice = h.user("alice");

  const response = await h.inject(alice, { method: "GET", url: "/api/gifs/search?q=cat" });
  assert.equal(response.statusCode, 503);
  assert.equal(response.json().error.code, "gif_search_unavailable");
});

test("the search route proxies Klipy and never echoes the key", async (t) => {
  const h = await createHarness({ KLIPY_API_KEY: "server-only-key" });
  t.after(() => h.close());
  const alice = h.user("alice");

  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
  });
  const requested: string[] = [];
  globalThis.fetch = ((input: string | URL) => {
    requested.push(String(input));
    return Promise.resolve(
      new Response(JSON.stringify(KLIPY_PAYLOAD), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
  }) as unknown as typeof fetch;

  const response = await h.inject(alice, { method: "GET", url: "/api/gifs/search?q=waving" });
  assert.equal(response.statusCode, 200, response.body);
  const body = response.json() as { items: Array<{ url: string }> };
  assert.equal(body.items.length, 1);
  assert.equal(body.items[0]?.url, "https://static.klipy.com/ii/d7/f3/p30ORxL1.gif");
  assert.equal(response.body.includes("server-only-key"), false, "the key stays server-side");
  assert.ok(requested[0]?.includes("key=server-only-key"));
  assert.ok(requested[0]?.includes("q=waving"));

  const anonymous = await h.inject(null, { method: "GET", url: "/api/gifs/search?q=cat" });
  assert.equal(anonymous.statusCode, 401);
});
