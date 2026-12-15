/**
 * Wave 5, `FR-46` / `FR-47`: read-aloud, the `tts_xai` gate and the account's
 * media preferences.
 *
 * Every test runs the real app: routes, SQLite, the conversation service and the
 * audit log. The only fake is the provider's HTTP client, which is the boundary
 * the product does not own — it is installed before the plugin loads, because
 * the adapter captures `fetch` when the plugin is constructed.
 */
import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import test from "node:test";
import type { FastifyInstance, HTTPMethods, LightMyRequestResponse } from "fastify";
import { TTS_TEXT_CAP, TTS_VOICES } from "../../src/server/tts/provider.js";
import {
  TEST_PASSWORD,
  createAccount,
  createFixture,
  loginAs,
  type AuthFixture,
} from "./support.js";

/** 64 hex characters: the AES key the provider store encrypts tokens under. */
const TOKEN_KEY = "0123456789abcdef".repeat(4);
const XAI_TOKEN = "xai-test-token-4321";
const MP3_BYTES = new Uint8Array([0xff, 0xfb, 0x90, 0x64, 0x00, 0x01]);

interface FakeCall {
  url: string;
  init: RequestInit | undefined;
}

interface FakeFetch {
  calls: FakeCall[];
  /** Replaces the answer every later provider call gets. */
  respond(handler: (call: FakeCall) => Response | Promise<Response>): void;
}

/**
 * Stands in for `globalThis.fetch` for the provider. Installed before the plugin
 * is registered, because `createTtsProvider` binds the client at construction.
 */
function installFakeFetch(t: TestContext): FakeFetch {
  const original = globalThis.fetch;
  const calls: FakeCall[] = [];
  let handler: ((call: FakeCall) => Response | Promise<Response>) | null = null;
  globalThis.fetch = async (input, init) => {
    const call: FakeCall = { url: String(input), init };
    calls.push(call);
    if (handler === null) throw new Error("fake fetch was not configured");
    return handler(call);
  };
  t.after(() => {
    globalThis.fetch = original;
  });
  return {
    calls,
    respond(next) {
      handler = next;
    },
  };
}

interface Harness extends AuthFixture {
  fake: FakeFetch;
}

async function makeHarness(
  t: TestContext,
  respond: (call: FakeCall) => Response | Promise<Response> = () => mp3(),
): Promise<Harness> {
  const fixture = await createFixture(t, { TOKEN_ENC_KEY: TOKEN_KEY });
  const fake = installFakeFetch(t);
  fake.respond(respond);
  return { ...fixture, fake };
}

function mp3(): Response {
  return new Response(MP3_BYTES, {
    status: 200,
    headers: { "content-type": "audio/mpeg" },
  });
}

function call(
  app: FastifyInstance,
  cookie: string | null,
  method: HTTPMethods,
  url: string,
  payload?: unknown,
): Promise<LightMyRequestResponse> {
  return app.inject({
    method,
    url,
    headers: {
      ...(cookie === null ? {} : { cookie }),
      ...(payload === undefined ? {} : { "content-type": "application/json" }),
    },
    payload: payload === undefined ? undefined : JSON.stringify(payload),
  });
}

interface SignedIn {
  id: number;
  handle: string;
  cookie: string;
}

async function signIn(
  fixture: AuthFixture,
  options: { handle: string; isAdmin?: boolean },
): Promise<SignedIn> {
  const account = await createAccount(fixture, options);
  const cookie = await loginAs(fixture, account.handle, TEST_PASSWORD);
  return { id: account.id, handle: account.handle, cookie };
}

/** Points the `tts` function at xAI and stores its token through the real console routes. */
async function configureXai(fixture: AuthFixture, admin: SignedIn): Promise<void> {
  const token = await call(fixture.app, admin.cookie, "PUT", "/api/admin/providers/xai", {
    token: XAI_TOKEN,
  });
  assert.equal(token.statusCode, 200);
  const fn = await call(fixture.app, admin.cookie, "PUT", "/api/admin/functions/tts", {
    provider: "xai",
  });
  assert.equal(fn.statusCode, 200);
}

async function selfMessage(
  fixture: AuthFixture,
  user: SignedIn,
  body: string,
): Promise<number> {
  const self = await call(fixture.app, user.cookie, "GET", "/api/conversations/self");
  assert.equal(self.statusCode, 200);
  const conversationId = self.json<{ conversation: { id: number } }>().conversation.id;
  const sent = await call(
    fixture.app,
    user.cookie,
    "POST",
    `/api/conversations/${conversationId}/messages`,
    { body },
  );
  assert.equal(sent.statusCode, 201);
  return sent.json<{ message: { id: number } }>().message.id;
}

function errorCode(response: LightMyRequestResponse): string {
  return response.json<{ error: { code: string } }>().error.code;
}

interface FeatureView {
  feature: string;
  enabled: boolean;
  enabledAt: number | null;
}

test("the xAI gate is per user, and an admin may enable themselves", async (t) => {
  const fixture = await makeHarness(t);
  const owner = await signIn(fixture, { handle: "ada", isAdmin: true });
  const grace = await signIn(fixture, { handle: "grace" });
  await configureXai(fixture, owner);
  const ownerMessage = await selfMessage(fixture, owner, "read this to me");
  const graceMessage = await selfMessage(fixture, grace, "and this");

  // A closed gate is a 403 before the provider is ever called.
  const closed = await call(fixture.app, grace.cookie, "POST", "/api/tts", {
    messageId: graceMessage,
  });
  assert.equal(closed.statusCode, 403);
  assert.equal(errorCode(closed), "tts_not_entitled");
  assert.equal(fixture.fake.calls.length, 0);

  const graceVoices = await call(fixture.app, grace.cookie, "GET", "/api/tts/voices");
  assert.equal(graceVoices.statusCode, 200);
  assert.deepEqual(graceVoices.json(), {
    provider: "xai",
    entitled: false,
    voices: [],
    defaultVoice: null,
  });

  // The admin exemption is what lets the owner try the voice before any rollout.
  const asAdmin = await call(fixture.app, owner.cookie, "POST", "/api/tts", {
    messageId: ownerMessage,
  });
  assert.equal(asAdmin.statusCode, 200);
  assert.equal(asAdmin.headers["content-type"], "audio/mpeg");
  assert.deepEqual(new Uint8Array(asAdmin.rawPayload), MP3_BYTES);

  // Enabling themselves writes the row and one audit entry.
  const enabled = await call(
    fixture.app,
    owner.cookie,
    "PUT",
    `/api/admin/users/${owner.id}/features`,
    { feature: "tts_xai", enabled: true },
  );
  assert.equal(enabled.statusCode, 200);
  const feature = enabled
    .json<{ features: FeatureView[] }>()
    .features.find((entry) => entry.feature === "tts_xai");
  assert.equal(feature?.enabled, true);
  assert.equal(typeof feature?.enabledAt, "number");

  // The route is admin-only, and only the known entitlement is accepted.
  const nonAdmin = await call(
    fixture.app,
    grace.cookie,
    "GET",
    `/api/admin/users/${grace.id}/features`,
  );
  assert.equal(nonAdmin.statusCode, 403);
  const unknownFeature = await call(
    fixture.app,
    owner.cookie,
    "PUT",
    `/api/admin/users/${grace.id}/features`,
    { feature: "tts_everything", enabled: true },
  );
  assert.equal(unknownFeature.statusCode, 400);
  assert.equal(errorCode(unknownFeature), "invalid_feature");

  const audit = fixture.db.get<{ action: string; target: string; detail: string }>(
    `SELECT action, target, detail FROM admin_audit ORDER BY id DESC LIMIT 1`,
  );
  assert.equal(audit?.action, "user.feature_enable");
  assert.equal(audit?.target, "@ada");
  assert.deepEqual(JSON.parse(audit?.detail ?? "{}"), { feature: "tts_xai" });

  // A repeated enable changes nothing, so it writes no second row.
  const again = await call(
    fixture.app,
    owner.cookie,
    "PUT",
    `/api/admin/users/${owner.id}/features`,
    { feature: "tts_xai", enabled: true },
  );
  assert.equal(again.statusCode, 200);
  assert.equal(
    fixture.db.all(`SELECT id FROM admin_audit WHERE action = 'user.feature_enable'`).length,
    1,
  );

  // Opening the gate for another account is what makes synthesis work there.
  await call(fixture.app, owner.cookie, "PUT", `/api/admin/users/${grace.id}/features`, {
    feature: "tts_xai",
    enabled: true,
  });
  const openVoices = await call(fixture.app, grace.cookie, "GET", "/api/tts/voices");
  assert.equal(openVoices.json<{ entitled: boolean }>().entitled, true);
  assert.equal(openVoices.json<{ voices: unknown[] }>().voices.length, TTS_VOICES.length);
  const asGrace = await call(fixture.app, grace.cookie, "POST", "/api/tts", {
    messageId: graceMessage,
  });
  assert.equal(asGrace.statusCode, 200);

  // Closing it again removes the row and the access in the same breath.
  const disabled = await call(
    fixture.app,
    owner.cookie,
    "PUT",
    `/api/admin/users/${grace.id}/features`,
    { feature: "tts_xai", enabled: false },
  );
  assert.equal(
    disabled.json<{ features: FeatureView[] }>().features.find((e) => e.feature === "tts_xai")
      ?.enabled,
    false,
  );
  const closedAgain = await call(fixture.app, grace.cookie, "POST", "/api/tts", {
    messageId: graceMessage,
  });
  assert.equal(closedAgain.statusCode, 403);
  assert.equal(errorCode(closedAgain), "tts_not_entitled");
});

test("voices follow the function map; local offers none and refuses synthesis", async (t) => {
  const fixture = await makeHarness(t);
  const owner = await signIn(fixture, { handle: "ada", isAdmin: true });
  const message = await selfMessage(fixture, owner, "read this to me");

  // Out of the box the function map says `local`: browser voice, no catalog.
  const local = await call(fixture.app, owner.cookie, "GET", "/api/tts/voices");
  assert.deepEqual(local.json(), {
    provider: "local",
    entitled: true,
    voices: [],
    defaultVoice: null,
  });
  const refused = await call(fixture.app, owner.cookie, "POST", "/api/tts", { messageId: message });
  assert.equal(refused.statusCode, 503);
  assert.equal(errorCode(refused), "tts_unavailable");

  // xAI with a token: the roster and the provider's default voice.
  await configureXai(fixture, owner);
  const xai = await call(fixture.app, owner.cookie, "GET", "/api/tts/voices");
  const catalog = xai.json<{
    provider: string;
    entitled: boolean;
    voices: { id: string; label: string }[];
    defaultVoice: string;
  }>();
  assert.equal(catalog.provider, "xai");
  assert.equal(catalog.entitled, true);
  assert.equal(catalog.voices.length, TTS_VOICES.length);
  assert.deepEqual(
    catalog.voices.find((voice) => voice.id === "eve"),
    { id: "eve", label: "Eve" },
  );
  assert.equal(catalog.defaultVoice, "eve");

  // The stored voice becomes the default the selector preselects.
  const saved = await call(fixture.app, owner.cookie, "POST", "/api/me/media-preferences", {
    ttsVoice: "ara",
  });
  assert.equal(saved.statusCode, 200);
  const afterChoice = await call(fixture.app, owner.cookie, "GET", "/api/tts/voices");
  assert.equal(afterChoice.json<{ defaultVoice: string }>().defaultVoice, "ara");

  // A configured provider without its token is unavailable, not a provider error.
  await call(fixture.app, owner.cookie, "DELETE", "/api/admin/providers/xai");
  const noToken = await call(fixture.app, owner.cookie, "POST", "/api/tts", { messageId: message });
  assert.equal(noToken.statusCode, 503);
  assert.equal(errorCode(noToken), "tts_unavailable");
  assert.equal(fixture.fake.calls.length, 0);
});

test("media preferences persist per account and reject unknown voices", async (t) => {
  const fixture = await makeHarness(t);
  const ada = await signIn(fixture, { handle: "ada" });
  const grace = await signIn(fixture, { handle: "grace" });

  // A fresh account: autoplay on (D-39), no chosen voice, profile shape intact.
  const initial = await call(fixture.app, ada.cookie, "GET", "/api/me/media-preferences");
  assert.equal(initial.statusCode, 200);
  const profile = initial.json<{
    user: { id: number; handle: string; preferences: { transcriptMode: string } };
    mediaPreferences: { ttsVoice: string | null; autoplayVoice: boolean };
  }>();
  assert.equal(profile.user.id, ada.id);
  assert.equal(profile.user.handle, "ada");
  assert.equal(typeof profile.user.preferences.transcriptMode, "string");
  assert.deepEqual(profile.mediaPreferences, { ttsVoice: null, autoplayVoice: true });

  // Each field is written on its own and leaves the other alone.
  const voice = await call(fixture.app, ada.cookie, "POST", "/api/me/media-preferences", {
    ttsVoice: "ara",
  });
  assert.deepEqual(voice.json<{ mediaPreferences: unknown }>().mediaPreferences, {
    ttsVoice: "ara",
    autoplayVoice: true,
  });
  const autoplay = await call(fixture.app, ada.cookie, "POST", "/api/me/media-preferences", {
    autoplayVoice: false,
  });
  assert.deepEqual(autoplay.json<{ mediaPreferences: unknown }>().mediaPreferences, {
    ttsVoice: "ara",
    autoplayVoice: false,
  });

  const stored = fixture.db.get<{ tts_voice: string | null; autoplay_voice: number }>(
    `SELECT tts_voice, autoplay_voice FROM users WHERE id = ?`,
    ada.id,
  );
  assert.deepEqual(stored, { tts_voice: "ara", autoplay_voice: 0 });

  // Null clears the choice; another account is untouched.
  const cleared = await call(fixture.app, ada.cookie, "POST", "/api/me/media-preferences", {
    ttsVoice: null,
  });
  assert.deepEqual(cleared.json<{ mediaPreferences: unknown }>().mediaPreferences, {
    ttsVoice: null,
    autoplayVoice: false,
  });
  const graceRead = await call(fixture.app, grace.cookie, "GET", "/api/me/media-preferences");
  assert.deepEqual(graceRead.json<{ mediaPreferences: unknown }>().mediaPreferences, {
    ttsVoice: null,
    autoplayVoice: true,
  });

  const unknown = await call(fixture.app, ada.cookie, "POST", "/api/me/media-preferences", {
    ttsVoice: "not-a-voice",
  });
  assert.equal(unknown.statusCode, 400);
  assert.equal(errorCode(unknown), "invalid_voice");
});

test("the text cap is enforced before the provider is called", async (t) => {
  const fixture = await makeHarness(t);
  const owner = await signIn(fixture, { handle: "ada", isAdmin: true });
  await configureXai(fixture, owner);

  const tooLong = await selfMessage(fixture, owner, "x".repeat(TTS_TEXT_CAP + 1));
  const refused = await call(fixture.app, owner.cookie, "POST", "/api/tts", {
    messageId: tooLong,
  });
  assert.equal(refused.statusCode, 400);
  assert.equal(errorCode(refused), "text_too_long");
  assert.equal(fixture.fake.calls.length, 0);

  // The cap counts the message's trimmed text, so exactly `TTS_TEXT_CAP` passes.
  const atCap = await selfMessage(fixture, owner, "y".repeat(TTS_TEXT_CAP));
  const allowed = await call(fixture.app, owner.cookie, "POST", "/api/tts", { messageId: atCap });
  assert.equal(allowed.statusCode, 200);
  assert.equal(fixture.fake.calls.length, 1);
  const sent = JSON.parse(String(fixture.fake.calls[0]?.init?.body)) as { input: string };
  assert.equal(sent.input.length, TTS_TEXT_CAP);

  // FR-46 never speaks an attachment: a message with no text has nothing to say.
  const silent = Number(
    fixture.db.run(
      `INSERT INTO messages (conversation_id, author_id, body, created_at)
       VALUES ((SELECT conversation_id FROM messages WHERE id = ?), ?, '', ?)`,
      atCap,
      owner.id,
      Date.now(),
    ).lastInsertRowid,
  );
  const noText = await call(fixture.app, owner.cookie, "POST", "/api/tts", { messageId: silent });
  assert.equal(noText.statusCode, 400);
  assert.equal(errorCode(noText), "no_text");
  assert.equal(fixture.fake.calls.length, 1);
});

test("an invisible, missing or deleted message is a 404, like any other read", async (t) => {
  const fixture = await makeHarness(t);
  const ada = await signIn(fixture, { handle: "ada", isAdmin: true });
  const grace = await signIn(fixture, { handle: "grace", isAdmin: true });
  await configureXai(fixture, ada);

  const message = await selfMessage(fixture, ada, "only ada may read this");
  const hidden = await call(fixture.app, grace.cookie, "POST", "/api/tts", { messageId: message });
  assert.equal(hidden.statusCode, 404);
  assert.equal(errorCode(hidden), "not_found");

  const missing = await call(fixture.app, grace.cookie, "POST", "/api/tts", {
    messageId: 999_999,
  });
  assert.equal(missing.statusCode, 404);
  assert.equal(errorCode(missing), "not_found");

  const deleted = await call(fixture.app, ada.cookie, "DELETE", `/api/messages/${message}`);
  assert.equal(deleted.statusCode, 200);
  const afterDelete = await call(fixture.app, ada.cookie, "POST", "/api/tts", {
    messageId: message,
  });
  assert.equal(afterDelete.statusCode, 404);
  assert.equal(errorCode(afterDelete), "not_found");

  // Nothing above reached the provider, so a hidden message costs nothing.
  assert.equal(fixture.fake.calls.length, 0);
});

test("provider failures map to 502 and a success carries the OpenAI-compatible body", async (t) => {
  const fixture = await makeHarness(t);
  const owner = await signIn(fixture, { handle: "ada", isAdmin: true });
  await configureXai(fixture, owner);
  const message = await selfMessage(fixture, owner, "read this to me");

  const failures: ((call: FakeCall) => Response | Promise<Response>)[] = [
    () => new Response("upstream sad", { status: 500, headers: { "content-type": "text/plain" } }),
    () => {
      throw new Error("ECONNREFUSED");
    },
    // A 200 that is really an error envelope is still a failure.
    () => new Response('{"error":"bad voice"}', {
      status: 200,
      headers: { "content-type": "application/json" },
    }),
    () => new Response(new Uint8Array(0), {
      status: 200,
      headers: { "content-type": "audio/mpeg" },
    }),
  ];
  for (const respond of failures) {
    fixture.fake.respond(respond);
    const failed = await call(fixture.app, owner.cookie, "POST", "/api/tts", {
      messageId: message,
    });
    assert.equal(failed.statusCode, 502);
    assert.equal(errorCode(failed), "provider_failure");
  }

  fixture.fake.respond(() => mp3());
  const ok = await call(fixture.app, owner.cookie, "POST", "/api/tts", {
    messageId: message,
    voice: "rex",
  });
  assert.equal(ok.statusCode, 200);
  assert.deepEqual(new Uint8Array(ok.rawPayload), MP3_BYTES);

  const requested = fixture.fake.calls.at(-1);
  assert.equal(requested?.url, "https://api.x.ai/v1/audio/speech");
  assert.equal(requested?.init?.method, "POST");
  assert.ok(requested?.init?.signal instanceof AbortSignal);
  const headers = new Headers(requested?.init?.headers);
  assert.equal(headers.get("authorization"), `Bearer ${XAI_TOKEN}`);
  assert.deepEqual(JSON.parse(String(requested?.init?.body)), {
    model: "grok-voice-latest",
    voice: "rex",
    input: "read this to me",
    response_format: "mp3",
  });
});

test("POST /api/tts is limited to 30 renders an hour per user", async (t) => {
  const fixture = await makeHarness(t);
  const owner = await signIn(fixture, { handle: "ada", isAdmin: true });
  await configureXai(fixture, owner);
  const message = await selfMessage(fixture, owner, "one short message");

  for (let index = 0; index < 30; index += 1) {
    const allowed = await call(fixture.app, owner.cookie, "POST", "/api/tts", {
      messageId: message,
    });
    assert.equal(allowed.statusCode, 200, `request ${index + 1} should be allowed`);
  }
  assert.equal(fixture.fake.calls.length, 30);

  const limited = await call(fixture.app, owner.cookie, "POST", "/api/tts", { messageId: message });
  assert.equal(limited.statusCode, 429);
  assert.equal(errorCode(limited), "rate_limited");
  // The limiter runs before the handler, so the refused request costs nothing.
  assert.equal(fixture.fake.calls.length, 30);

  // The bucket is per account, not global: another user still gets through.
  const grace = await signIn(fixture, { handle: "grace", isAdmin: true });
  const other = await call(fixture.app, grace.cookie, "POST", "/api/tts", { messageId: message });
  assert.equal(other.statusCode, 404, "grace cannot see ada's notes-to-self");
});
