import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  BULGE_SPECS,
  DEFAULT_OUTPUT_QUALITY,
  FILTER_ORDER,
  FILTER_SPECS,
  JPEG_SPECS,
  MAX_WIDTH,
  QUALITY_JITTER,
  addNub,
  applyBrightness,
  applyBulge,
  applyContrast,
  applyFilters,
  applyNoise,
  applySaturation,
  applySharpen,
  brightnessDelta,
  bulgeWarpPoint,
  clamp,
  clampByte,
  cloneSettings,
  contrastFactor,
  createDefaultSettings,
  effectiveNubValues,
  edgeTearRects,
  findNub,
  fitCanvasSize,
  jitterQuality,
  moveNub,
  noiseRange,
  outputQuality,
  removeNub,
  resetSettings,
  resolveBulgePasses,
  sampleBilinear,
  saturationScale,
  setBulgeGlobals,
  setNubOverrideEnabled,
  setNubOverrideValue,
  sharpenAmount,
} from "../../miniapps/deepfry/fry.js";
import type { ImageDataLike, Nub } from "../../miniapps/deepfry/fry.js";

function image(width: number, height: number, pixels: number[]): ImageDataLike {
  return { width, height, data: Uint8ClampedArray.from(pixels) };
}

test("defaults and slider specs match the reference ranges and order", () => {
  assert.equal(MAX_WIDTH, 800);
  assert.equal(DEFAULT_OUTPUT_QUALITY, 0.8);
  assert.equal(QUALITY_JITTER, 0.025);
  assert.deepEqual(FILTER_ORDER, ["brightness", "contrast", "sharpen", "saturation", "noise"]);

  assert.deepEqual(FILTER_SPECS.brightness, { min: -10, max: 30, step: 1, default: 15 });
  assert.deepEqual(FILTER_SPECS.contrast, { min: 0, max: 300, step: 1, default: 155 });
  assert.deepEqual(FILTER_SPECS.sharpen, { min: 0, max: 800, step: 1, default: 83 });
  assert.deepEqual(FILTER_SPECS.saturation, { min: 0, max: 300, step: 1, default: 0 });
  assert.deepEqual(FILTER_SPECS.noise, { min: 0, max: 100, step: 1, default: 18 });

  assert.deepEqual(JPEG_SPECS.repetitions, { min: 1, max: 200, step: 1, default: 28 });
  assert.deepEqual(JPEG_SPECS.quality, { min: 0, max: 0.5, step: 0.025, default: 0.175 });

  assert.deepEqual(BULGE_SPECS.strength, { min: -1, max: 1, step: 0.05, default: 0.7 });
  assert.deepEqual(BULGE_SPECS.radius, { min: 0, max: 1, step: 0.05, default: 0.2 });

  const defaults = createDefaultSettings();
  assert.deepEqual(defaults, {
    filters: { brightness: 15, contrast: 155, sharpen: 83, saturation: 0, noise: 18 },
    jpeg: { before: false, after: true, repetitions: 28, quality: 0.175 },
    bulge: { enabled: true, strength: 0.7, radius: 0.2 },
    nubs: [],
  });

  // Fresh default objects must not be shared across calls.
  const another = createDefaultSettings();
  assert.notEqual(defaults, another);
  assert.notEqual(defaults.filters, another.filters);
  assert.notEqual(defaults.nubs, another.nubs);
  another.filters.brightness = -10;
  assert.equal(defaults.filters.brightness, 15);
});

test("deepfry manifest declares the built-in editor contract", () => {
  const manifest = JSON.parse(
    readFileSync(join(process.cwd(), "miniapps/deepfry/manifest.json"), "utf8"),
  );
  assert.equal(manifest.id, "deepfry");
  assert.equal(manifest.name, "Deep Fryer");
  assert.equal(manifest.version, "0.1.0");
  assert.equal(manifest.entry, "index.html");
  assert.equal(manifest.icon, "icon.svg");
  assert.deepEqual(manifest.players, { min: 1, max: 1 });
  assert.deepEqual([...manifest.permissions].sort(), ["attach", "state"]);
  assert.equal(manifest.maxStake, 0);
  assert.equal(manifest.maxPayout, 0);
});

test("nub state transitions add, move, remove and clone without mutation", () => {
  const base = createDefaultSettings();
  const withOne = addNub(base, { id: "nub-1", x: 120, y: 80 });
  assert.equal(base.nubs.length, 0, "addNub must not mutate the input");
  assert.deepEqual(withOne.nubs, [{ id: "nub-1", x: 120, y: 80, override: null }]);
  assert.throws(() => addNub(withOne, { id: "nub-1", x: 1, y: 1 }));

  const withTwo = addNub(withOne, { id: "nub-2", x: 10, y: 20 });
  assert.deepEqual(
    withTwo.nubs.map((nub) => nub.id),
    ["nub-1", "nub-2"],
  );

  const moved = moveNub(withTwo, "nub-1", 300, 400);
  assert.deepEqual(findNub(moved, "nub-1"), { id: "nub-1", x: 300, y: 400, override: null });
  assert.deepEqual(findNub(withTwo, "nub-1"), { id: "nub-1", x: 120, y: 80, override: null });

  const removed = removeNub(moved, "nub-1");
  assert.deepEqual(
    removed.nubs.map((nub) => nub.id),
    ["nub-2"],
  );
  assert.equal(removeNub(removed, "missing"), removed);

  const copied = cloneSettings(withTwo);
  assert.deepEqual(copied, withTwo);
  assert.notEqual(copied.nubs, withTwo.nubs);
  assert.notEqual(copied.nubs[0], withTwo.nubs[0]);

  const reset = resetSettings();
  assert.deepEqual(reset, createDefaultSettings());
});

test("effective nub values follow globals until overridden and unchecking clears", () => {
  let settings = addNub(createDefaultSettings(), { id: "nub-1", x: 50, y: 60 });
  const nub = settings.nubs[0] as Nub;
  assert.deepEqual(effectiveNubValues(nub, settings.bulge), {
    strength: 0.7,
    radius: 0.2,
    overridden: false,
  });

  // Ticking the checkbox initialises the override from the current globals.
  settings = setBulgeGlobals(settings, { strength: 0.25, radius: 0.4 });
  settings = setNubOverrideEnabled(settings, "nub-1", true);
  assert.deepEqual(findNub(settings, "nub-1")?.override, { strength: 0.25, radius: 0.4 });

  // Changing a per-node slider updates only that node and keeps its override.
  settings = setNubOverrideValue(settings, "nub-1", "strength", -0.5);
  settings = setNubOverrideValue(settings, "nub-1", "radius", 0.15);
  assert.deepEqual(findNub(settings, "nub-1")?.override, { strength: -0.5, radius: 0.15 });

  // Global changes do not affect overridden nodes.
  settings = setBulgeGlobals(settings, { strength: 0.9, radius: 0.9 });
  assert.deepEqual(
    effectiveNubValues(findNub(settings, "nub-1") as Nub, settings.bulge),
    { strength: -0.5, radius: 0.15, overridden: true },
  );

  // A second, non-overridden node follows the globals.
  settings = addNub(settings, { id: "nub-2", x: 200, y: 200 });
  assert.deepEqual(
    effectiveNubValues(findNub(settings, "nub-2") as Nub, settings.bulge),
    { strength: 0.9, radius: 0.9, overridden: false },
  );

  // Enabling an existing override does not reset it.
  settings = setNubOverrideEnabled(settings, "nub-1", true);
  assert.deepEqual(findNub(settings, "nub-1")?.override, { strength: -0.5, radius: 0.15 });

  // Unticking clears the override and the node follows the globals again.
  settings = setNubOverrideEnabled(settings, "nub-1", false);
  assert.equal(findNub(settings, "nub-1")?.override, null);
  assert.deepEqual(effectiveNubValues(findNub(settings, "nub-1") as Nub, settings.bulge), {
    strength: 0.9,
    radius: 0.9,
    overridden: false,
  });
});

test("per-node override values seed from globals, clamp and reject bad fields", () => {
  let settings = addNub(createDefaultSettings(), { id: "nub-1", x: 0, y: 0 });
  // Advancing from an unchecked state initialises from current globals.
  settings = setBulgeGlobals(settings, { strength: 0.35, radius: 0.6 });
  settings = setNubOverrideValue(settings, "nub-1", "strength", 0.8);
  assert.deepEqual(findNub(settings, "nub-1")?.override, { strength: 0.8, radius: 0.6 });

  settings = setNubOverrideValue(settings, "nub-1", "radius", 5);
  assert.equal(findNub(settings, "nub-1")?.override?.radius, 1);
  settings = setNubOverrideValue(settings, "nub-1", "strength", -9);
  assert.equal(findNub(settings, "nub-1")?.override?.strength, -1);

  // Changing globals afterwards leaves the override alone.
  settings = setBulgeGlobals(settings, { strength: -0.2, radius: 0.1 });
  assert.deepEqual(findNub(settings, "nub-1")?.override, { strength: -1, radius: 1 });

  assert.throws(() => setNubOverrideValue(settings, "nub-1", "bogus" as never, 1));
  assert.equal(clamp(Number.NaN, 0, 1, 0.5), 0.5);
});

test("resolveBulgePasses scales radius by (w+h)/2 and honours enable/overrides/order", () => {
  let settings = addNub(createDefaultSettings(), { id: "nub-1", x: 100, y: 50 });
  settings = addNub(settings, { id: "nub-2", x: 200, y: 150 });

  const passes = resolveBulgePasses(settings, 800, 600);
  assert.deepEqual(passes, [
    { id: "nub-1", x: 100, y: 50, radius: 0.2 * 700, strength: 0.7 },
    { id: "nub-2", x: 200, y: 150, radius: 0.2 * 700, strength: 0.7 },
  ]);

  settings = setNubOverrideEnabled(settings, "nub-1", true);
  settings = setNubOverrideValue(settings, "nub-1", "strength", -0.25);
  settings = setNubOverrideValue(settings, "nub-1", "radius", 0.5);
  settings = setBulgeGlobals(settings, { strength: 0.4, radius: 0.1 });
  assert.deepEqual(resolveBulgePasses(settings, 320, 240), [
    { id: "nub-1", x: 100, y: 50, radius: 0.5 * 280, strength: -0.25 },
    { id: "nub-2", x: 200, y: 150, radius: 0.1 * 280, strength: 0.4 },
  ]);

  settings = setBulgeGlobals(settings, { enabled: false });
  assert.deepEqual(resolveBulgePasses(settings, 800, 600), []);
});

test("jittered quality, output quality, edge tear and canvas fit helpers", () => {
  assert.equal(jitterQuality(0.175, 0), 0.175);
  assert.ok(Math.abs(jitterQuality(0.175, 0.5) - 0.1875) < 1e-12);
  assert.ok(Math.abs(jitterQuality(0.175, 1) - 0.2) < 1e-12);
  assert.equal(jitterQuality(0, 0), 0);
  assert.ok(Math.abs(jitterQuality(0.5, 0.5) - 0.5125) < 1e-12);
  assert.ok(Math.abs(jitterQuality(0.175, 2) - 0.225) < 1e-12);

  let settings = createDefaultSettings();
  assert.equal(outputQuality(settings), 0.175);
  settings = { ...settings, jpeg: { ...settings.jpeg, after: false, quality: 0.3 } };
  assert.equal(outputQuality(settings), 0.8);
  settings = { ...settings, jpeg: { ...settings.jpeg, after: true, quality: 0.3 } };
  assert.equal(outputQuality(settings), 0.3);

  assert.deepEqual(edgeTearRects(100, 50), [
    { sx: 0, sy: 0, sw: 100, sh: 2, dx: 0, dy: -1, dw: 100, dh: 2 },
    { sx: 0, sy: 48, sw: 100, sh: 1, dx: 0, dy: 49, dw: 100, dh: 1 },
  ]);
  assert.deepEqual(edgeTearRects(10, 2), [
    { sx: 0, sy: 0, sw: 10, sh: 2, dx: 0, dy: -1, dw: 10, dh: 2 },
    { sx: 0, sy: 0, sw: 10, sh: 1, dx: 0, dy: 1, dw: 10, dh: 1 },
  ]);
  assert.deepEqual(edgeTearRects(10, 1), []);
  assert.deepEqual(edgeTearRects(0, 10), []);

  assert.deepEqual(fitCanvasSize(1600, 900), { width: 800, height: 450 });
  assert.deepEqual(fitCanvasSize(400, 300), { width: 400, height: 300 });
  assert.deepEqual(fitCanvasSize(800, 600), { width: 800, height: 600 });
  assert.deepEqual(fitCanvasSize(1000, 2001), { width: 800, height: 1601 });
  assert.deepEqual(fitCanvasSize(1, 1), { width: 1, height: 1 });
});

test("Caman-compatible filter math helpers match the reference formulas", () => {
  assert.equal(brightnessDelta(15), 38); // floor(255 * 0.15)
  assert.equal(brightnessDelta(-10), -26); // floor(255 * -0.1)
  assert.equal(contrastFactor(0), 1);
  assert.ok(Math.abs(contrastFactor(155) - Math.pow(2.55, 2)) < 1e-12);
  assert.equal(saturationScale(0), 0);
  assert.equal(saturationScale(100), -1);
  assert.equal(saturationScale(300), -3);
  assert.equal(sharpenAmount(83), 0.83);
  assert.ok(Math.abs(noiseRange(18) - 45.9) < 1e-12);
  assert.equal(noiseRange(-18), 45.9);
  assert.equal(clampByte(-3), 0);
  assert.equal(clampByte(300), 255);
  assert.equal(clampByte(127.6), 128);

  const bright = image(1, 1, [100, 200, 250, 128]);
  applyBrightness(bright, 15);
  assert.deepEqual([...bright.data], [138, 238, 255, 128]);

  const dark = image(1, 1, [10, 20, 30, 255]);
  applyBrightness(dark, -10);
  assert.deepEqual([...dark.data], [0, 0, 4, 255]);

  const zeroContrast = image(1, 1, [10, 128, 250, 255]);
  applyContrast(zeroContrast, 0);
  assert.deepEqual([...zeroContrast.data], [10, 128, 250, 255]);

  const contrast = image(1, 1, [100, 128, 200, 255]);
  applyContrast(contrast, 100); // factor 4
  assert.deepEqual(
    [...contrast.data],
    [17, 130, 255, 255],
    "factor 4 scales around mid-grey and clamps",
  );

  const sat = image(1, 1, [200, 100, 50, 255]);
  applySaturation(sat, 100); // scale -1
  assert.deepEqual([...sat.data], [200, 0, 0, 255]);

  const noSat = image(1, 1, [200, 100, 50, 255]);
  applySaturation(noSat, 0);
  assert.deepEqual([...noSat.data], [200, 100, 50, 255]);

  const noiseZero = image(1, 1, [120, 130, 140, 255]);
  applyNoise(noiseZero, 10, () => 0.5);
  assert.deepEqual([...noiseZero.data], [120, 130, 140, 255]);

  const noiseUp = image(1, 1, [120, 130, 140, 255]);
  applyNoise(noiseUp, 10, () => 1);
  assert.deepEqual([...noiseUp.data], [146, 156, 166, 255]); // +25.5 rounded

  const noiseDown = image(1, 1, [10, 130, 250, 255]);
  applyNoise(noiseDown, 10, () => 0);
  assert.deepEqual([...noiseDown.data], [0, 105, 225, 255]);

  const sharpFlat = image(3, 3, [
    100, 150, 200, 255, 100, 150, 200, 255, 100, 150, 200, 255,
    100, 150, 200, 255, 100, 150, 200, 255, 100, 150, 200, 255,
    100, 150, 200, 255, 100, 150, 200, 255, 100, 150, 200, 255,
  ]);
  applySharpen(sharpFlat, 83);
  for (const value of sharpFlat.data) {
    // Constant regions are unchanged by the sharpen kernel (edge clamping included).
    assert.ok(value === 100 || value === 150 || value === 200 || value === 255);
  }
  assert.deepEqual(
    [...sharpFlat.data.slice(0, 4)],
    [100, 150, 200, 255],
  );

  const sharpEdge = image(3, 3, [
    100, 100, 100, 255, 100, 100, 100, 255, 100, 100, 100, 255,
    100, 100, 100, 255, 200, 200, 200, 255, 100, 100, 100, 255,
    100, 100, 100, 255, 100, 100, 100, 255, 100, 100, 100, 255,
  ]);
  applySharpen(sharpEdge, 83);
  // Center: (1 + 4*0.83)*200 - 0.83*(4*100) = 4.32*200 - 332 = 532 -> 255.
  assert.deepEqual([...sharpEdge.data.slice(16, 20)], [255, 255, 255, 255]);
  // Top-middle: 4.32*100 - 0.83*(200 + 3*100) = 432 - 415 = 17.
  assert.deepEqual([...sharpEdge.data.slice(4, 8)], [17, 17, 17, 255]);
  // Alpha is untouched everywhere.
  for (let i = 3; i < sharpEdge.data.length; i += 4) assert.equal(sharpEdge.data[i], 255);
});

test("applyFilters applies only non-zero filters in the reference order", () => {
  const filters = { brightness: 15, contrast: 155, sharpen: 83, saturation: 0, noise: 18 };
  const actual = image(2, 2, [20, 80, 160, 255, 200, 40, 90, 255, 10, 10, 10, 255, 255, 128, 64, 255]);
  const expected = image(2, 2, [...actual.data]);
  applyBrightness(expected, filters.brightness);
  applyContrast(expected, filters.contrast);
  applySharpen(expected, filters.sharpen);
  applyNoise(expected, filters.noise, () => 0.75);
  applyFilters(actual, filters, () => 0.75);
  assert.deepEqual([...actual.data], [...expected.data]);

  // Saturation 300 after brightness+contrast differs from applying saturation first.
  const orderA = image(1, 1, [128, 64, 32, 255]);
  const orderB = image(1, 1, [128, 64, 32, 255]);
  applyFilters(orderA, { brightness: 15, contrast: 0, sharpen: 0, saturation: 100, noise: 0 });
  const manual = image(1, 1, [128, 64, 32, 255]);
  applyBrightness(manual, 15);
  applySaturation(manual, 100);
  assert.deepEqual([...orderA.data], [...manual.data]);

  // Zero noise must not call the rng; zero saturation leaves colours alone.
  const untouched = image(1, 1, [200, 100, 50, 255]);
  applyFilters(untouched, { brightness: 0, contrast: 0, sharpen: 0, saturation: 0, noise: 0 }, () => {
    throw new Error("rng should not be called for zero noise");
  });
  assert.deepEqual([...untouched.data], [200, 100, 50, 255]);
  assert.notDeepEqual([...orderA.data], [...orderB.data]);
});

test("bulgeWarpPoint mirrors glfx bulgePinch for identity, bulge, pinch and clamps", () => {
  const identity = bulgeWarpPoint(10, 20, 5, 5, 50, 0);
  assert.deepEqual(identity, { x: 10, y: 20 });

  const outside = bulgeWarpPoint(100, 20, 5, 5, 30, 0.7);
  assert.deepEqual(outside, { x: 100, y: 20 });

  const centre = bulgeWarpPoint(5, 5, 5, 5, 30, 0.7);
  assert.deepEqual(centre, { x: 5, y: 5 });

  // Positive strength samples closer to the centre (magnifying bulge).
  const bulged = bulgeWarpPoint(20, 5, 5, 5, 60, 1);
  assert.ok(bulged.x > 5 && bulged.x < 20);
  assert.ok(Math.abs(bulged.y - 5) < 1e-9);
  const percent = 15 / 60; // 0.25
  const edge = 1 / percent; // 4
  const t = percent / edge;
  const smooth = t * t * (3 - 2 * t);
  const scale = 1 + (smooth - 1) * 0.75;
  assert.ok(Math.abs(bulged.x - (5 + 15 * scale)) < 1e-9);

  // Negative strength samples farther from the centre (pinch).
  const pinched = bulgeWarpPoint(20, 5, 5, 5, 60, -1);
  assert.ok(pinched.x > 20);
  const factor = Math.pow(percent, 1 - 0.75) * (1 / percent);
  const pinchScale = 1 + (factor - 1) * (1 - percent);
  assert.ok(Math.abs(pinched.x - (5 + 15 * pinchScale)) < 1e-9);

  // Strength is clamped to [-1, 1] and radius 0 is a no-op.
  assert.deepEqual(bulgeWarpPoint(20, 5, 5, 5, 60, 9), bulgeWarpPoint(20, 5, 5, 5, 60, 1));
  assert.deepEqual(bulgeWarpPoint(20, 5, 5, 5, 0, 1), { x: 20, y: 5 });
});

test("sampleBilinear and applyBulge distort pixels predictably", () => {
  const row = [0, 0, 0, 255, 100, 100, 100, 255];
  assert.deepEqual([...sampleBilinear(row, 2, 1, 0.5, 0.5, new Uint8ClampedArray(4))], [0, 0, 0, 255]);
  assert.deepEqual([...sampleBilinear(row, 2, 1, 1.5, 0.5, new Uint8ClampedArray(4))], [100, 100, 100, 255]);
  assert.deepEqual([...sampleBilinear(row, 2, 1, 1.0, 0.5, new Uint8ClampedArray(4))], [50, 50, 50, 255]);

  const passes = [{ id: "n1", x: 3.5, y: 3.5, radius: 4, strength: 1 }];
  const source: number[] = [];
  for (let y = 0; y < 7; y += 1) {
    for (let x = 0; x < 7; x += 1) {
      if (x === 3 && y === 3) source.push(255, 0, 0, 255);
      else source.push(0, 0, 255, 255);
    }
  }
  const warped = image(7, 7, source);
  applyBulge(warped, passes);
  // Centre keeps the red pixel.
  assert.deepEqual([...warped.data.slice((3 * 7 + 3) * 4, (3 * 7 + 3) * 4 + 4)], [255, 0, 0, 255]);
  // One pixel right of the centre now blends some red in.
  const right = (3 * 7 + 4) * 4;
  assert.ok(warped.data[right] > 0);
  assert.ok(warped.data[right] < 255);
  assert.ok(warped.data[right + 2] < 255);

  // Identity passes leave the image untouched.
  const planar = image(4, 4, source);
  const copy = [...planar.data];
  applyBulge(planar, []);
  applyBulge(planar, [{ id: "zero", x: 2, y: 2, radius: 3, strength: 0 }]);
  assert.deepEqual([...planar.data], copy);
});
