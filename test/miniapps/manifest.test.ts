import assert from "node:assert/strict";
import test from "node:test";
import { parseManifest } from "../../src/server/miniapps/manifest.js";

const base = {
  id: "coin-duel",
  name: "Coin Duel",
  version: "0.1.0",
  entry: "index.html",
  players: { min: 2, max: 2 },
  permissions: ["members", "stake", "settle"],
};

test("parseManifest accepts a valid manifest and applies maxStake/maxPayout defaults", () => {
  const parsed = parseManifest(base);
  assert.equal(parsed.id, "coin-duel");
  assert.equal(parsed.maxStake, 20);
  assert.equal(parsed.maxPayout, 0);
  assert.deepEqual(parsed.players, { min: 2, max: 2 });
});

test("parseManifest accepts optional description, icon and explicit limits", () => {
  const parsed = parseManifest({
    ...base,
    description: "Two players, one coin.",
    icon: "icon.svg",
    maxStake: 50,
    maxPayout: 100000,
  });
  assert.equal(parsed.description, "Two players, one coin.");
  assert.equal(parsed.icon, "icon.svg");
  assert.equal(parsed.maxStake, 50);
  assert.equal(parsed.maxPayout, 100000);
});

test("parseManifest rejects unknown fields", () => {
  assert.throws(() => parseManifest({ ...base, extra: true }));
});

test("parseManifest rejects invalid ids, names, versions and paths", () => {
  assert.throws(() => parseManifest({ ...base, id: "A" }));
  assert.throws(() => parseManifest({ ...base, id: "a" }));
  assert.throws(() => parseManifest({ ...base, id: "a".repeat(33) }));
  assert.throws(() => parseManifest({ ...base, name: "x".repeat(41) }));
  assert.throws(() => parseManifest({ ...base, version: "not-semver" }));
  assert.throws(() => parseManifest({ ...base, entry: "../index.html" }));
  assert.throws(() => parseManifest({ ...base, entry: "/index.html" }));
  assert.throws(() => parseManifest({ ...base, entry: "" }));
  assert.throws(() => parseManifest({ ...base, entry: "app.js" }));
  assert.throws(() => parseManifest({ ...base, icon: "../icon.svg" }));
  assert.throws(() => parseManifest({ ...base, icon: "icon.gif" }));
});

test("parseManifest accepts the attach permission and zero maxStake", () => {
  const parsed = parseManifest({
    ...base,
    permissions: ["members", "attach"],
    maxStake: 0,
    maxPayout: 0,
  });
  assert.deepEqual(parsed.permissions, ["members", "attach"]);
  assert.equal(parsed.maxStake, 0);
  assert.equal(parsed.maxPayout, 0);
});

test("parseManifest rejects bad player bounds, permissions and limits", () => {
  assert.throws(() => parseManifest({ ...base, players: { min: 0, max: 2 } }));
  assert.throws(() => parseManifest({ ...base, players: { min: 1, max: 11 } }));
  assert.throws(() => parseManifest({ ...base, players: { min: 3, max: 2 } }));
  assert.throws(() => parseManifest({ ...base, players: { min: 1.5, max: 2 } }));
  assert.throws(() => parseManifest({ ...base, permissions: ["members", "root"] }));
  assert.throws(() => parseManifest({ ...base, permissions: ["members", "members"] }));
  assert.throws(() => parseManifest({ ...base, maxStake: -1 }));
  assert.throws(() => parseManifest({ ...base, maxStake: 51 }));
  assert.throws(() => parseManifest({ ...base, maxStake: 2.5 }));
  assert.throws(() => parseManifest({ ...base, maxPayout: -1 }));
  assert.throws(() => parseManifest({ ...base, maxPayout: 100001 }));
  assert.throws(() => parseManifest({ ...base, description: "x".repeat(161) }));
});
