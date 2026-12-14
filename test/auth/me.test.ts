/**
 * `PATCH /me` and `POST /me/avatar`: the fields a user may change, the ones they
 * may not, and avatar replacement with the old file removed.
 */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import sharp from "sharp";
import { createAccount, createFixture, loginAs, TEST_PASSWORD } from "./support.js";

function multipart(data: Buffer, filename: string, contentType: string) {
  const boundary = "----browntown-test-boundary";
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\n` +
      `Content-Type: ${contentType}\r\n\r\n`,
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  return {
    body: Buffer.concat([head, data, tail]),
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

async function png(width: number, height: number, colour: string): Promise<Buffer> {
  return sharp({ create: { width, height, channels: 3, background: colour } })
    .png()
    .toBuffer();
}

test("PATCH /me changes the profile and preferences", async (t) => {
  const fixture = await createFixture(t);
  await createAccount(fixture, { handle: "ada", displayName: "Ada Lovelace" });
  const cookie = await loginAs(fixture, "ada");

  const patched = await fixture.app.inject({
    method: "PATCH",
    url: "/api/me",
    headers: { cookie },
    payload: {
      displayName: "Ada K. Lovelace",
      statusText: "  on the train  ",
      theme: "amethyst",
      themeMode: "dark",
      transcriptMode: "below",
    },
  });
  assert.equal(patched.statusCode, 200);
  const user = patched.json().user;
  assert.equal(user.displayName, "Ada K. Lovelace");
  assert.equal(user.statusText, "on the train");
  assert.equal(user.preferences.theme, "amethyst");
  assert.equal(user.preferences.themeMode, "dark");
  assert.equal(user.preferences.transcriptMode, "below");

  const me = await fixture.app.inject({ method: "GET", url: "/api/me", headers: { cookie } });
  assert.equal(me.json().user.displayName, "Ada K. Lovelace");
  assert.equal(me.json().user.preferences.theme, "amethyst");

  const cleared = await fixture.app.inject({
    method: "PATCH",
    url: "/api/me",
    headers: { cookie },
    payload: { statusText: "" },
  });
  assert.equal(cleared.statusCode, 200);
  assert.equal(cleared.json().user.statusText, null);
});

test("PATCH /me rejects fields that belong to another user or the server", async (t) => {
  const fixture = await createFixture(t);
  const ada = await createAccount(fixture, { handle: "ada", displayName: "Ada Lovelace" });
  const grace = await createAccount(fixture, { handle: "grace" });
  const cookie = await loginAs(fixture, "ada");

  for (const payload of [
    { id: grace.id, displayName: "Hijacked" },
    { isAdmin: true },
    { handle: "renamed" },
    { userId: grace.id },
    { passwordHash: "x" },
  ]) {
    const response = await fixture.app.inject({
      method: "PATCH",
      url: "/api/me",
      headers: { cookie },
      payload,
    });
    assert.equal(response.statusCode, 400, `payload ${JSON.stringify(payload)}`);
    assert.equal(response.json().error.code, "validation");
  }

  const me = await fixture.app.inject({ method: "GET", url: "/api/me", headers: { cookie } });
  assert.equal(me.json().user.id, ada.id);
  assert.equal(me.json().user.handle, "ada");
  assert.equal(me.json().user.displayName, "Ada Lovelace");
  assert.equal(me.json().user.isAdmin, false);
});

test("PATCH /me enforces the field limits", async (t) => {
  const fixture = await createFixture(t);
  await createAccount(fixture, { handle: "ada" });
  const cookie = await loginAs(fixture, "ada");

  const cases: Array<[Record<string, unknown>, string]> = [
    [{ displayName: "   " }, "invalid_display_name"],
    [{ displayName: "x".repeat(33) }, "invalid_display_name"],
    [{ statusText: "x".repeat(141) }, "invalid_status_text"],
    [{ statusText: "two\nlines" }, "invalid_status_text"],
    [{ theme: "Not A Theme!" }, "invalid_theme"],
    [{ themeMode: "sepia" }, "validation"],
    [{ transcriptMode: "sometimes" }, "validation"],
  ];
  for (const [payload, code] of cases) {
    const response = await fixture.app.inject({
      method: "PATCH",
      url: "/api/me",
      headers: { cookie },
      payload,
    });
    assert.equal(response.statusCode, 400, `payload ${JSON.stringify(payload)}`);
    assert.equal(response.json().error.code, code, `payload ${JSON.stringify(payload)}`);
  }

  const ok = await fixture.app.inject({
    method: "PATCH",
    url: "/api/me",
    headers: { cookie },
    payload: { displayName: "x".repeat(32), statusText: "y".repeat(140), theme: null },
  });
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.json().user.displayName.length, 32);
  assert.equal(ok.json().user.statusText?.length, 140);
  assert.equal(ok.json().user.preferences.theme, "");
});

test("POST /me/avatar stores a 256 px webp and deletes the one it replaced", async (t) => {
  const fixture = await createFixture(t);
  const ada = await createAccount(fixture, { handle: "ada" });
  const cookie = await loginAs(fixture, "ada");
  const mediaDir = join(fixture.dir, "media");

  const first = multipart(await png(400, 400, "#3366ff"), "me.png", "image/png");
  const uploaded = await fixture.app.inject({
    method: "POST",
    url: "/api/me/avatar",
    headers: { cookie, "content-type": first.contentType },
    payload: first.body,
  });
  assert.equal(uploaded.statusCode, 200);
  assert.equal(uploaded.json().user.avatarUrl, `/api/users/${ada.id}/avatar`);

  const firstKey = fixture.users.getAccount(ada.id)?.avatarKey;
  assert.ok(typeof firstKey === "string" && firstKey.endsWith(".webp"));
  assert.equal(existsSync(join(mediaDir, firstKey ?? "")), true);

  const served = await fixture.app.inject({
    method: "GET",
    url: `/api/users/${ada.id}/avatar`,
    headers: { cookie },
  });
  assert.equal(served.statusCode, 200);
  assert.equal(served.headers["content-type"], "image/webp");
  assert.ok(served.rawPayload.byteLength > 0);

  const second = multipart(await png(400, 400, "#ff6633"), "me2.png", "image/png");
  const replaced = await fixture.app.inject({
    method: "POST",
    url: "/api/me/avatar",
    headers: { cookie, "content-type": second.contentType },
    payload: second.body,
  });
  assert.equal(replaced.statusCode, 200);

  const secondKey = fixture.users.getAccount(ada.id)?.avatarKey;
  assert.notEqual(secondKey, firstKey);
  assert.equal(existsSync(join(mediaDir, firstKey ?? "")), false);
  assert.equal(existsSync(join(mediaDir, secondKey ?? "")), true);
});

test("POST /me/avatar refuses a non-image and a non-multipart body", async (t) => {
  const fixture = await createFixture(t);
  const ada = await createAccount(fixture, { handle: "ada" });
  const cookie = await loginAs(fixture, "ada");

  const json = await fixture.app.inject({
    method: "POST",
    url: "/api/me/avatar",
    headers: { cookie },
    payload: { avatar: "data:image/png;base64,AAAA" },
  });
  assert.equal(json.statusCode, 415);
  assert.equal(json.json().error.code, "unsupported_media_type");

  const fake = multipart(Buffer.from("this is not an image"), "avatar.png", "image/png");
  const rejected = await fixture.app.inject({
    method: "POST",
    url: "/api/me/avatar",
    headers: { cookie, "content-type": fake.contentType },
    payload: fake.body,
  });
  assert.equal(rejected.statusCode, 415);
  assert.equal(rejected.json().error.code, "unsupported_image");
  assert.equal(fixture.users.getAccount(ada.id)?.avatarKey, null);
});

test("the avatar route needs a session and 404s without one stored", async (t) => {
  const fixture = await createFixture(t);
  const ada = await createAccount(fixture, { handle: "ada" });
  const cookie = await loginAs(fixture, "ada");

  const anonymous = await fixture.app.inject({
    method: "GET",
    url: `/api/users/${ada.id}/avatar`,
  });
  assert.equal(anonymous.statusCode, 401);

  const missing = await fixture.app.inject({
    method: "GET",
    url: `/api/users/${ada.id}/avatar`,
    headers: { cookie },
  });
  assert.equal(missing.statusCode, 404);
});

test("PATCH /me still needs a valid session and password bodies stay strict", async (t) => {
  const fixture = await createFixture(t);
  await createAccount(fixture, { handle: "ada" });

  const anonymous = await fixture.app.inject({
    method: "PATCH",
    url: "/api/me",
    payload: { displayName: "Nope" },
  });
  assert.equal(anonymous.statusCode, 401);

  const cookie = await loginAs(fixture, "ada");
  const extra = await fixture.app.inject({
    method: "POST",
    url: "/api/me/password",
    headers: { cookie },
    payload: {
      currentPassword: TEST_PASSWORD,
      newPassword: "a brand new passphrase",
      userId: 2,
    },
  });
  assert.equal(extra.statusCode, 400);
  assert.equal(extra.json().error.code, "validation");
});
