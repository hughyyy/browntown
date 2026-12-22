/**
 * Flair self-service, effective resolution under suppress/overwrite overrides
 * and expiry (`FR-58`, `D-59`, `D-62`).
 */
import assert from "node:assert/strict";
import test from "node:test";
import type { FlairView } from "../../src/shared/types.js";
import {
  applyEffect,
  sweepExpiredFlairOverrides,
} from "../../src/server/surfaces/effects.js";
import { api, seedUser, type ErrorShape } from "../chat/helpers.js";
import { captureLogger, makeSurfaceHarness } from "./helpers.js";

test("PATCH /me/flair trims, caps at 16 and returns effective FlairView", async (t) => {
  const h = await makeSurfaceHarness();
  t.after(() => h.close());
  const alice = seedUser(h, { handle: "alice" });
  const bob = seedUser(h, { handle: "bob" });

  const set = await api(h, alice, "PATCH", "/api/me/flair", { flair: "  Ace ✨  " });
  assert.equal(set.statusCode, 200, set.body);
  assert.deepEqual(set.json<{ flair: FlairView }>().flair, {
    flair: "Ace ✨",
    suppressedUntil: null,
    override: null,
    effective: "Ace ✨",
  });

  const read = await api(h, bob, "GET", `/api/users/${alice.id}/flair`);
  assert.equal(read.statusCode, 200);
  assert.deepEqual(read.json<FlairView>(), {
    flair: "Ace ✨",
    suppressedUntil: null,
    override: null,
    effective: "Ace ✨",
  });

  const exact = await api(h, alice, "PATCH", "/api/me/flair", { flair: "🎉".repeat(16) });
  assert.equal(exact.statusCode, 200);
  assert.equal(exact.json<{ flair: FlairView }>().flair.effective, "🎉".repeat(16));

  const tooLong = await api(h, alice, "PATCH", "/api/me/flair", { flair: "x".repeat(17) });
  assert.equal(tooLong.statusCode, 400);
  assert.equal(tooLong.json<ErrorShape>().error.code, "invalid_flair");

  const newline = await api(h, alice, "PATCH", "/api/me/flair", { flair: "a\nb" });
  assert.equal(newline.statusCode, 400);

  const cleared = await api(h, alice, "PATCH", "/api/me/flair", { flair: "   " });
  assert.equal(cleared.statusCode, 200);
  assert.equal(cleared.json<{ flair: FlairView }>().flair.effective, null);

  const unknown = await api(h, bob, "GET", "/api/users/99999/flair");
  assert.equal(unknown.statusCode, 404);
});

test("flair effective states: suppressed, overwritten, expired and restored", async (t) => {
  const h = await makeSurfaceHarness();
  t.after(() => h.close());
  const alice = seedUser(h, { handle: "alice" });
  const bob = seedUser(h, { handle: "bob" });
  const now = Date.now();

  await api(h, alice, "PATCH", "/api/me/flair", { flair: "Base" });

  // Suppress: hidden, then returns at expiry.
  applyEffect(h.db, h.hub, "suppress_member_flair", { userId: alice.id }, now);
  const suppressed = await api(h, bob, "GET", `/api/users/${alice.id}/flair`);
  const suppressedView = suppressed.json<FlairView>();
  assert.equal(suppressedView.flair, "Base");
  assert.equal(suppressedView.effective, null);
  assert.equal(suppressedView.override, null);
  assert.equal(suppressedView.suppressedUntil, now + 8 * 3_600_000);

  // Expiry is evaluated on read even before the sweep runs.
  h.db.run(
    `UPDATE flair_overrides SET expires_at = ? WHERE user_id = ?`,
    now - 1,
    alice.id,
  );
  const expiredRead = await api(h, bob, "GET", `/api/users/${alice.id}/flair`);
  assert.deepEqual(expiredRead.json<FlairView>(), {
    flair: "Base",
    suppressedUntil: null,
    override: null,
    effective: "Base",
  });

  // Overwrite wins while active.
  applyEffect(h.db, h.hub, "overwrite_member_flair", {
    userId: alice.id,
    flair: "Champ",
    durationHours: 2,
  }, now);
  const overwritten = await api(h, bob, "GET", `/api/users/${alice.id}/flair`);
  assert.deepEqual(overwritten.json<FlairView>(), {
    flair: "Base",
    suppressedUntil: null,
    override: "Champ",
    effective: "Champ",
  });

  // Self-service base flair does not erase the active override.
  await api(h, alice, "PATCH", "/api/me/flair", { flair: "NewBase" });
  const stillOverwritten = await api(h, bob, "GET", `/api/users/${alice.id}/flair`);
  assert.equal(stillOverwritten.json<FlairView>().effective, "Champ");
  assert.equal(stillOverwritten.json<FlairView>().flair, "NewBase");

  // The sweep deletes the expired row and emits flair.restored.
  const capture = captureLogger();
  h.db.run(
    `UPDATE flair_overrides SET expires_at = ? WHERE user_id = ?`,
    now - 1,
    alice.id,
  );
  const removed = sweepExpiredFlairOverrides(h.db, h.hub, now, capture.logger);
  assert.equal(removed, 1);
  assert.equal(
    h.db.get<{ count: number }>(
      `SELECT COUNT(*) AS count FROM flair_overrides WHERE user_id = ?`,
      alice.id,
    )?.count,
    0,
  );
  assert.deepEqual(capture.events, ["flair.restored"]);

  const restored = await api(h, bob, "GET", `/api/users/${alice.id}/flair`);
  assert.deepEqual(restored.json<FlairView>(), {
    flair: "NewBase",
    suppressedUntil: null,
    override: null,
    effective: "NewBase",
  });
});
