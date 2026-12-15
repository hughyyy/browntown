/**
 * `GET /api/config` — the GIF provider moves to the browser (`D-27` changed).
 * The route is public, hands out the Klipy key when one is configured, and must
 * stay usable (200, `apiKey: null`) when there is none.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createProviderService } from "../../src/server/providers/service.js";
import { createHarness } from "./helpers.js";

interface ConfigBody {
  gifs: {
    provider: string;
    apiKey: string | null;
    baseUrl: string;
    imageHosts: string[];
  };
  version: string;
}

test("without a key the config still answers 200 with apiKey: null", async (t) => {
  const h = await createHarness();
  t.after(() => h.close());

  const response = await h.inject(null, { method: "GET", url: "/api/config" });
  assert.equal(response.statusCode, 200, response.body);
  const body = response.json() as ConfigBody;
  assert.deepEqual(body.gifs, {
    provider: "klipy",
    apiKey: null,
    baseUrl: "https://api.klipy.com",
    imageHosts: [
      "https://static.klipy.com",
      "https://static1.klipy.com",
      "https://static2.klipy.com",
    ],
  });
  assert.equal(body.version, h.config.version);
  assert.equal(response.body.includes("KLIPY_API_KEY"), false, "no env names leak");
});

test("a configured key is served to an anonymous caller without a session", async (t) => {
  const h = await createHarness({ KLIPY_API_KEY: "public-by-decision" });
  t.after(() => h.close());

  const response = await h.inject(null, { method: "GET", url: "/api/config" });
  assert.equal(response.statusCode, 200, response.body);
  assert.equal((response.json() as ConfigBody).gifs.apiKey, "public-by-decision");
});

test("the public config route is rate limited", async (t) => {
  const h = await createHarness();
  t.after(() => h.close());

  let lastStatus = 0;
  for (let attempt = 0; attempt < 61; attempt += 1) {
    const response = await h.inject(null, { method: "GET", url: "/api/config" });
    lastStatus = response.statusCode;
    if (lastStatus === 429) break;
  }
  assert.equal(lastStatus, 429, "the 61st call in a minute is refused");
});

test("a key saved in the console is served to the browser, ahead of the environment", async (t) => {
  const TOKEN_KEY = "a".repeat(64);
  const h = await createHarness({ TOKEN_ENC_KEY: TOKEN_KEY, KLIPY_API_KEY: "from-env-key" });
  t.after(() => h.close());

  const providers = createProviderService(h.db, { tokenKey: TOKEN_KEY });
  providers.setProviderToken("klipy", "console-key-abcdef1234");

  const response = await h.inject(null, { method: "GET", url: "/api/config" });
  assert.equal(response.statusCode, 200, response.body);
  const body = response.json() as ConfigBody;
  assert.equal(body.gifs.apiKey, "console-key-abcdef1234");
});
