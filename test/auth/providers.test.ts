/**
 * `FR-52a` / `D-50`: provider tokens are encrypted at rest, write-only over HTTP,
 * and the function map merges stored rows over defaults.
 */
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import {
  TokenCipherError,
  TokenKeyError,
  createTokenCipher,
} from "../../src/server/providers/crypto.js";
import { createAccount, createFixture, loginAs } from "./support.js";

const KEY = "0123456789abcdef".repeat(4);
const OTHER_KEY = "fedcba9876543210".repeat(4);
const KEY_ID = "01234567";
const TOKEN = "xai-secret-token-123456";

/** Flips the first character of a base64url part without changing its length. */
function flipped(part: string): string {
  const first = part[0];
  return `${first === "A" ? "B" : "A"}${part.slice(1)}`;
}

async function adminFixture(t: TestContext, env: Record<string, string> = {}) {
  const fixture = await createFixture(t, env);
  await createAccount(fixture, { handle: "root", isAdmin: true });
  const cookie = await loginAs(fixture, "root");
  return { fixture, cookie };
}

test("the cipher round-trips and never reuses an IV", () => {
  const cipher = createTokenCipher(KEY);
  assert.equal(cipher.keyId, KEY_ID);

  const envelope = cipher.encrypt(TOKEN);
  const parts = envelope.split(":");
  assert.equal(parts.length, 5);
  assert.equal(parts[0], "v1");
  assert.equal(parts[1], KEY_ID);
  assert.equal(envelope.includes("secret"), false);
  assert.equal(cipher.decrypt(envelope), TOKEN);
  assert.notEqual(cipher.encrypt(TOKEN), cipher.encrypt(TOKEN));
});

test("tampering, a foreign key and a corrupt envelope are refused", () => {
  const cipher = createTokenCipher(KEY);
  const envelope = cipher.encrypt(TOKEN);
  const parts = envelope.split(":");

  const badCiphertext = [...parts];
  badCiphertext[4] = flipped(badCiphertext[4]);
  assert.throws(() => cipher.decrypt(badCiphertext.join(":")), TokenCipherError);

  const badTag = [...parts];
  badTag[3] = flipped(badTag[3]);
  assert.throws(() => cipher.decrypt(badTag.join(":")), TokenCipherError);

  assert.throws(
    () => createTokenCipher(OTHER_KEY).decrypt(envelope),
    /different TOKEN_ENC_KEY/,
  );
  assert.throws(() => cipher.decrypt("not-an-envelope"), TokenCipherError);
  assert.throws(() => cipher.decrypt("v2:01234567:a:b:c"), TokenCipherError);
});

test("a missing or malformed TOKEN_ENC_KEY is a clear TokenKeyError", () => {
  assert.throws(() => createTokenCipher(null), TokenKeyError);
  assert.throws(() => createTokenCipher(""), TokenKeyError);
  assert.throws(() => createTokenCipher("short"), /64 hex characters/);
  assert.throws(() => createTokenCipher("z".repeat(64)), /64 hex characters/);
  assert.equal(createTokenCipher(KEY).keyId, KEY_ID);
});

test("a stored token is masked, never echoed, and encrypted at rest", async (t) => {
  const { fixture, cookie } = await adminFixture(t, { TOKEN_ENC_KEY: KEY });

  const initial = await fixture.app.inject({
    method: "GET",
    url: "/api/admin/providers",
    headers: { cookie },
  });
  assert.equal(initial.statusCode, 200);
  assert.equal(initial.json().length, 5);
  assert.deepEqual(
    initial.json().map((entry: { provider: string }) => entry.provider),
    ["klipy", "xai", "openrouter", "huggingface", "scrappey"],
  );
  for (const entry of initial.json()) {
    assert.equal(entry.configured, false);
    assert.equal(entry.last4, null);
    assert.equal(entry.updatedAt, null);
  }

  const saved = await fixture.app.inject({
    method: "PUT",
    url: "/api/admin/providers/xai",
    headers: { cookie },
    payload: { token: TOKEN },
  });
  assert.equal(saved.statusCode, 200);
  assert.equal(saved.json().provider, "xai");
  assert.equal(saved.json().configured, true);
  assert.equal(saved.json().last4, "3456");
  assert.equal(typeof saved.json().updatedAt, "number");
  assert.equal(saved.payload.includes(TOKEN), false);

  const listed = await fixture.app.inject({
    method: "GET",
    url: "/api/admin/providers",
    headers: { cookie },
  });
  assert.equal(listed.payload.includes(TOKEN), false);
  const xai = listed.json().find((entry: { provider: string }) => entry.provider === "xai");
  assert.equal(xai.configured, true);
  assert.equal(xai.last4, "3456");

  const row = fixture.db.get<{ token_ciphertext: string; key_id: string }>(
    `SELECT token_ciphertext, key_id FROM provider_settings WHERE provider = 'xai'`,
  );
  assert.ok(row?.token_ciphertext.startsWith(`v1:${KEY_ID}:`));
  assert.equal(row?.token_ciphertext.includes(TOKEN), false);
  assert.equal(row?.key_id, KEY_ID);

  const removed = await fixture.app.inject({
    method: "DELETE",
    url: "/api/admin/providers/xai",
    headers: { cookie },
  });
  assert.equal(removed.statusCode, 204);
  const after = await fixture.app.inject({
    method: "GET",
    url: "/api/admin/providers",
    headers: { cookie },
  });
  assert.equal(
    after.json().find((entry: { provider: string }) => entry.provider === "xai").configured,
    false,
  );
});

test("an unreadable row reports configured with no last4 instead of failing", async (t) => {
  const { fixture, cookie } = await adminFixture(t, { TOKEN_ENC_KEY: KEY });
  await fixture.app.inject({
    method: "PUT",
    url: "/api/admin/providers/klipy",
    headers: { cookie },
    payload: { token: TOKEN },
  });

  fixture.db.run(
    `UPDATE provider_settings SET token_ciphertext = 'v1:${KEY_ID}:AAAA:AAAA:AAAA' WHERE provider = 'klipy'`,
  );
  const listed = await fixture.app.inject({
    method: "GET",
    url: "/api/admin/providers",
    headers: { cookie },
  });
  assert.equal(listed.statusCode, 200);
  const klipy = listed.json().find((entry: { provider: string }) => entry.provider === "klipy");
  assert.equal(klipy.configured, true);
  assert.equal(klipy.last4, null);
});

test("unknown providers are 400 and non-admins are 403", async (t) => {
  const fixture = await createFixture(t, { TOKEN_ENC_KEY: KEY });
  await createAccount(fixture, { handle: "root", isAdmin: true });
  await createAccount(fixture, { handle: "ada" });
  const rootCookie = await loginAs(fixture, "root");
  const adaCookie = await loginAs(fixture, "ada");

  const unknown = await fixture.app.inject({
    method: "PUT",
    url: "/api/admin/providers/mistral",
    headers: { cookie: rootCookie },
    payload: { token: TOKEN },
  });
  assert.equal(unknown.statusCode, 400);
  assert.equal(unknown.json().error.code, "invalid_provider");

  const unknownDelete = await fixture.app.inject({
    method: "DELETE",
    url: "/api/admin/providers/mistral",
    headers: { cookie: rootCookie },
  });
  assert.equal(unknownDelete.statusCode, 400);

  for (const request of [
    { method: "GET" as const, url: "/api/admin/providers" },
    { method: "PUT" as const, url: "/api/admin/providers/xai" },
    { method: "DELETE" as const, url: "/api/admin/providers/xai" },
    { method: "GET" as const, url: "/api/admin/functions" },
    { method: "PUT" as const, url: "/api/admin/functions/gifs" },
  ]) {
    const member = await fixture.app.inject({
      ...request,
      headers: { cookie: adaCookie },
      payload: request.method === "PUT" ? { token: TOKEN, provider: "local" } : undefined,
    });
    assert.equal(member.statusCode, 403, `${request.method} ${request.url}`);
    assert.equal(member.json().error.code, "forbidden");

    const anonymous = await fixture.app.inject({
      ...request,
      payload: request.method === "PUT" ? { token: TOKEN } : undefined,
    });
    assert.equal(anonymous.statusCode, 401, `anonymous ${request.method} ${request.url}`);
  }
});

test("writing without TOKEN_ENC_KEY is a 503 and reading still works", async (t) => {
  const { fixture, cookie } = await adminFixture(t);

  const listed = await fixture.app.inject({
    method: "GET",
    url: "/api/admin/providers",
    headers: { cookie },
  });
  assert.equal(listed.statusCode, 200);
  assert.equal(listed.json().length, 5);

  const blocked = await fixture.app.inject({
    method: "PUT",
    url: "/api/admin/providers/openrouter",
    headers: { cookie },
    payload: { token: TOKEN },
  });
  assert.equal(blocked.statusCode, 503);
  assert.equal(blocked.json().error.code, "token_encryption_unavailable");
  assert.equal(
    fixture.db.get(`SELECT provider FROM provider_settings WHERE provider = 'openrouter'`),
    undefined,
  );
});

test("the function map merges stored rows over the five defaults", async (t) => {
  const { fixture, cookie } = await adminFixture(t);

  const defaults = await fixture.app.inject({
    method: "GET",
    url: "/api/admin/functions",
    headers: { cookie },
  });
  assert.equal(defaults.statusCode, 200);
  assert.deepEqual(defaults.json(), [
    { function: "transcription", provider: "local", model: "small", voice: null },
    { function: "agents", provider: "xai", model: null, voice: null },
    { function: "tts", provider: "local", model: null, voice: null },
    { function: "gifs", provider: "klipy", model: null, voice: null },
    { function: "web_search", provider: "scrappey", model: null, voice: null },
  ]);

  const gifs = await fixture.app.inject({
    method: "PUT",
    url: "/api/admin/functions/gifs",
    headers: { cookie },
    payload: { provider: "local" },
  });
  assert.equal(gifs.statusCode, 200);
  assert.deepEqual(gifs.json(), { function: "gifs", provider: "local", model: null, voice: null });

  const transcription = await fixture.app.inject({
    method: "PUT",
    url: "/api/admin/functions/transcription",
    headers: { cookie },
    payload: { provider: "huggingface", model: "large-v3", voice: "  " },
  });
  assert.equal(transcription.statusCode, 200);
  assert.deepEqual(transcription.json(), {
    function: "transcription",
    provider: "huggingface",
    model: "large-v3",
    voice: null,
  });

  const merged = await fixture.app.inject({
    method: "GET",
    url: "/api/admin/functions",
    headers: { cookie },
  });
  const byFunction = new Map(
    merged.json().map((setting: { function: string }) => [setting.function, setting]),
  );
  assert.equal(merged.json().length, 5);
  assert.deepEqual(byFunction.get("gifs"), {
    function: "gifs",
    provider: "local",
    model: null,
    voice: null,
  });
  assert.equal((byFunction.get("agents") as { provider: string }).provider, "xai");
  assert.equal(fixture.db.all(`SELECT function FROM function_settings`).length, 2);

  const badProvider = await fixture.app.inject({
    method: "PUT",
    url: "/api/admin/functions/tts",
    headers: { cookie },
    payload: { provider: "nonsense" },
  });
  assert.equal(badProvider.statusCode, 400);
  assert.equal(badProvider.json().error.code, "invalid_provider");

  const badFunction = await fixture.app.inject({
    method: "PUT",
    url: "/api/admin/functions/pigeons",
    headers: { cookie },
    payload: { provider: "local" },
  });
  assert.equal(badFunction.statusCode, 400);
  assert.equal(badFunction.json().error.code, "invalid_function");
});

test("a short token is stored without a mask", async (t) => {
  const { fixture, cookie } = await adminFixture(t, { TOKEN_ENC_KEY: KEY });
  const saved = await fixture.app.inject({
    method: "PUT",
    url: "/api/admin/providers/huggingface",
    headers: { cookie },
    payload: { token: "abc" },
  });
  assert.equal(saved.statusCode, 200);
  assert.equal(saved.json().configured, true);
  assert.equal(saved.json().last4, null);
});

test("two different keys cannot read each other's rows", async (t) => {
  const { fixture, cookie } = await adminFixture(t, { TOKEN_ENC_KEY: KEY });
  await fixture.app.inject({
    method: "PUT",
    url: "/api/admin/providers/scrappey",
    headers: { cookie },
    payload: { token: TOKEN },
  });

  const envelope = fixture.db.get<{ token_ciphertext: string }>(
    `SELECT token_ciphertext FROM provider_settings WHERE provider = 'scrappey'`,
  );
  assert.throws(() => createTokenCipher(OTHER_KEY).decrypt(envelope?.token_ciphertext ?? ""));
});
