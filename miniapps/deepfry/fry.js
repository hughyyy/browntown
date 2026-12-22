// Pure state, defaults and pipeline math for the Deep Fryer mini-app.
// No DOM, no bridge, no network: everything here is unit-testable under `node --test`.
// Filter formulas mirror CamanJS (MIT) and the bulge warp mirrors glfx.js (MIT),
// as observed in deepfriedmemes.com (fetched 2026-12-22).

/** Output canvas width cap (reference behaviour; kept here so it can be raised later). */
export const MAX_WIDTH = 800;

/** Filter application order (reference `rerender`). */
export const FILTER_ORDER = Object.freeze([
  "brightness",
  "contrast",
  "sharpen",
  "saturation",
  "noise",
]);

export const FILTER_SPECS = Object.freeze({
  brightness: Object.freeze({ min: -10, max: 30, step: 1, default: 15 }),
  contrast: Object.freeze({ min: 0, max: 300, step: 1, default: 155 }),
  sharpen: Object.freeze({ min: 0, max: 800, step: 1, default: 83 }),
  saturation: Object.freeze({ min: 0, max: 300, step: 1, default: 0 }),
  noise: Object.freeze({ min: 0, max: 100, step: 1, default: 18 }),
});

export const JPEG_SPECS = Object.freeze({
  repetitions: Object.freeze({ min: 1, max: 200, step: 1, default: 28 }),
  quality: Object.freeze({ min: 0, max: 0.5, step: 0.025, default: 0.175 }),
});

export const BULGE_SPECS = Object.freeze({
  strength: Object.freeze({ min: -1, max: 1, step: 0.05, default: 0.7 }),
  radius: Object.freeze({ min: 0, max: 1, step: 0.05, default: 0.2 }),
});

/** Output JPEG quality when the after-JPEG pass is off. */
export const DEFAULT_OUTPUT_QUALITY = 0.8;

/** Random quality jitter added per JPEG pass: quality + rand(0…0.025). */
export const QUALITY_JITTER = 0.025;

/** @returns {{brightness:number,contrast:number,sharpen:number,saturation:number,noise:number}} */
export function createDefaultFilters() {
  return {
    brightness: FILTER_SPECS.brightness.default,
    contrast: FILTER_SPECS.contrast.default,
    sharpen: FILTER_SPECS.sharpen.default,
    saturation: FILTER_SPECS.saturation.default,
    noise: FILTER_SPECS.noise.default,
  };
}

/** @returns {{before:boolean,after:boolean,repetitions:number,quality:number}} */
export function createDefaultJpeg() {
  return {
    before: false,
    after: true,
    repetitions: JPEG_SPECS.repetitions.default,
    quality: JPEG_SPECS.quality.default,
  };
}

/** @returns {{enabled:boolean,strength:number,radius:number}} */
export function createDefaultBulge() {
  return {
    enabled: true,
    strength: BULGE_SPECS.strength.default,
    radius: BULGE_SPECS.radius.default,
  };
}

/** Fresh default settings for a newly loaded image (no nubs). */
export function createDefaultSettings() {
  return {
    filters: createDefaultFilters(),
    jpeg: createDefaultJpeg(),
    bulge: createDefaultBulge(),
    nubs: [],
  };
}

/** Deep copy so callers can't share mutable objects across reset/session. */
export function cloneSettings(settings) {
  return {
    filters: { ...settings.filters },
    jpeg: { ...settings.jpeg },
    bulge: { ...settings.bulge },
    nubs: settings.nubs.map((nub) => ({
      id: nub.id,
      x: nub.x,
      y: nub.y,
      override: nub.override ? { ...nub.override } : null,
    })),
  };
}

/** Clamp a finite number into [min, max]; non-finite falls back to the default/min. */
export function clamp(value, min, max, fallback = min) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, number));
}

/** Clamp a slider value to a spec's range. */
export function clampToSpec(value, spec) {
  return clamp(value, spec.min, spec.max, spec.default ?? spec.min);
}

// ---------------------------------------------------------------------------
// Nub / state helpers (immutable: each returns a new settings object)

/** @returns {{strength:number,radius:number,overridden:boolean}} */
export function effectiveNubValues(nub, bulge) {
  if (nub.override) {
    return {
      strength: nub.override.strength,
      radius: nub.override.radius,
      overridden: true,
    };
  }
  return { strength: bulge.strength, radius: bulge.radius, overridden: false };
}

/** Add a nub `{id,x,y}` (canvas pixel coordinates) at the end of the nub order. */
export function addNub(settings, nub) {
  if (!nub || typeof nub.id !== "string" || nub.id.length === 0) {
    throw new Error("nub id is required");
  }
  if (settings.nubs.some((existing) => existing.id === nub.id)) {
    throw new Error(`duplicate nub id: ${nub.id}`);
  }
  const override = nub.override
    ? {
        strength: clampToSpec(nub.override.strength, BULGE_SPECS.strength),
        radius: clampToSpec(nub.override.radius, BULGE_SPECS.radius),
      }
    : null;
  return {
    ...settings,
    nubs: [
      ...settings.nubs,
      {
        id: nub.id,
        x: Number.isFinite(nub.x) ? nub.x : 0,
        y: Number.isFinite(nub.y) ? nub.y : 0,
        override,
      },
    ],
  };
}

/** Move a nub to new canvas pixel coordinates. */
export function moveNub(settings, id, x, y) {
  const nx = Number.isFinite(x) ? x : 0;
  const ny = Number.isFinite(y) ? y : 0;
  return {
    ...settings,
    nubs: settings.nubs.map((nub) => (nub.id === id ? { ...nub, x: nx, y: ny } : nub)),
  };
}

/** Remove a nub by id (no-op when it does not exist). */
export function removeNub(settings, id) {
  const nubs = settings.nubs.filter((nub) => nub.id !== id);
  if (nubs.length === settings.nubs.length) return settings;
  return { ...settings, nubs };
}

/** Find a nub by id. */
export function findNub(settings, id) {
  return settings.nubs.find((nub) => nub.id === id) ?? null;
}

/**
 * Enable or disable a per-node override. Enabling initialises a fresh override
 * from the current global strength/radius; disabling clears it (follow globals again).
 */
export function setNubOverrideEnabled(settings, id, enabled) {
  return {
    ...settings,
    nubs: settings.nubs.map((nub) => {
      if (nub.id !== id) return nub;
      if (!enabled) return { ...nub, override: null };
      if (nub.override) return nub;
      return {
        ...nub,
        override: {
          strength: settings.bulge.strength,
          radius: settings.bulge.radius,
        },
      };
    }),
  };
}

/** Clear a nub's override so it follows the globals again. */
export function clearNubOverride(settings, id) {
  return setNubOverrideEnabled(settings, id, false);
}

/**
 * Set one field of a nub's override. Advancing from an unchecked state creates
 * the override seeded from the current global values first.
 */
export function setNubOverrideValue(settings, id, field, value) {
  if (field !== "strength" && field !== "radius") {
    throw new Error(`unknown nub override field: ${field}`);
  }
  const clamped = clampToSpec(value, BULGE_SPECS[field]);
  return {
    ...settings,
    nubs: settings.nubs.map((nub) => {
      if (nub.id !== id) return nub;
      const base = nub.override ?? {
        strength: settings.bulge.strength,
        radius: settings.bulge.radius,
      };
      return { ...nub, override: { ...base, [field]: clamped } };
    }),
  };
}

/**
 * Update global bulge settings. Nubs keep their own overrides untouched;
 * non-overridden nubs follow the new globals.
 */
export function setBulgeGlobals(settings, patch = {}) {
  const bulge = { ...settings.bulge };
  if (typeof patch.enabled === "boolean") bulge.enabled = patch.enabled;
  if (patch.strength !== undefined) {
    bulge.strength = clampToSpec(patch.strength, BULGE_SPECS.strength);
  }
  if (patch.radius !== undefined) {
    bulge.radius = clampToSpec(patch.radius, BULGE_SPECS.radius);
  }
  return { ...settings, bulge };
}

/** Reset everything (filters, JPEG, bulge, nubs/overrides) to reference defaults. */
export function resetSettings() {
  return createDefaultSettings();
}

/**
 * Resolve every nub into a glfx-style bulge pass in canvas pixels.
 * Radius is scaled by `(width + height) / 2`; returns [] when bulge is disabled.
 */
export function resolveBulgePasses(settings, width, height) {
  if (!settings.bulge.enabled) return [];
  const scale = (width + height) / 2;
  return settings.nubs.map((nub) => {
    const values = effectiveNubValues(nub, settings.bulge);
    return {
      id: nub.id,
      x: nub.x,
      y: nub.y,
      radius: values.radius * scale,
      strength: values.strength,
    };
  });
}

// ---------------------------------------------------------------------------
// JPEG / geometry helpers

/** Quality for one JPEG pass: max(0, quality + random * 0.025). */
export function jitterQuality(quality, random = Math.random()) {
  const q = Number.isFinite(quality) ? quality : 0;
  const r = Number.isFinite(random) ? random : 0;
  return Math.max(0, q + r * QUALITY_JITTER);
}

/** Final output JPEG quality: `quality` when `after` is on, else 0.8. */
export function outputQuality(settings) {
  return settings.jpeg.after ? settings.jpeg.quality : DEFAULT_OUTPUT_QUALITY;
}

/**
 * The two 2-px edge-tear draws from the reference pipeline:
 * top 2 rows shifted up 1 px, and the second-last row copied onto the last row
 * (the site's `img.height - 2` → `height - 1` tear).
 * Returned as source/destination rectangles for `ctx.drawImage`.
 */
export function edgeTearRects(width, height) {
  if (!(width > 0) || !(height >= 2)) return [];
  return [
    { sx: 0, sy: 0, sw: width, sh: 2, dx: 0, dy: -1, dw: width, dh: 2 },
    { sx: 0, sy: height - 2, sw: width, sh: 1, dx: 0, dy: height - 1, dw: width, dh: 1 },
  ];
}

/** Canvas size for an image: width = min(MAX_WIDTH, image width), aspect preserved. */
export function fitCanvasSize(imageWidth, imageHeight, maxWidth = MAX_WIDTH) {
  const sourceWidth = Math.max(1, Math.floor(imageWidth));
  const sourceHeight = Math.max(1, Math.floor(imageHeight));
  if (sourceWidth <= maxWidth) {
    return { width: sourceWidth, height: sourceHeight };
  }
  return {
    width: maxWidth,
    height: Math.max(1, Math.round((sourceHeight * maxWidth) / sourceWidth)),
  };
}

// ---------------------------------------------------------------------------
// Filter math (CamanJS-compatible formulas, RGBA bytes in `image.data`)
//
// `image` is `{ data: Uint8ClampedArray | number[], width, height }` in RGBA order.
// The apply* functions mutate `image.data` in place and return `image`.

export function brightnessDelta(adjust) {
  return Math.floor(255 * (adjust / 100));
}

export function contrastFactor(adjust) {
  return Math.pow((adjust + 100) / 100, 2);
}

export function saturationScale(adjust) {
  return adjust === 0 ? 0 : adjust * -0.01;
}

export function sharpenAmount(amount) {
  return amount / 100;
}

export function noiseRange(adjust) {
  return Math.abs(adjust) * 2.55;
}

export function clampByte(value) {
  if (value <= 0) return 0;
  if (value >= 255) return 255;
  return Math.round(value);
}

export function applyBrightness(image, adjust) {
  const delta = brightnessDelta(adjust);
  if (delta === 0) return image;
  const { data } = image;
  for (let i = 0; i < data.length; i += 4) {
    data[i] = clampByte(data[i] + delta);
    data[i + 1] = clampByte(data[i + 1] + delta);
    data[i + 2] = clampByte(data[i + 2] + delta);
  }
  return image;
}

export function applyContrast(image, adjust) {
  const factor = contrastFactor(adjust);
  if (factor === 1) return image;
  const { data } = image;
  for (let i = 0; i < data.length; i += 4) {
    for (let c = 0; c < 3; c += 1) {
      const channel = data[i + c] / 255;
      data[i + c] = clampByte(((channel - 0.5) * factor + 0.5) * 255);
    }
  }
  return image;
}

export function applySharpen(image, amountValue) {
  const amount = sharpenAmount(amountValue);
  if (amount === 0) return image;
  const { data, width, height } = image;
  const source = data.slice ? data.slice() : Array.from(data);
  const centerWeight = 4 * amount + 1;
  for (let y = 0; y < height; y += 1) {
    const upY = y > 0 ? y - 1 : 0;
    const downY = y < height - 1 ? y + 1 : height - 1;
    for (let x = 0; x < width; x += 1) {
      const leftX = x > 0 ? x - 1 : 0;
      const rightX = x < width - 1 ? x + 1 : width - 1;
      const here = (y * width + x) * 4;
      const up = (upY * width + x) * 4;
      const down = (downY * width + x) * 4;
      const left = (y * width + leftX) * 4;
      const right = (y * width + rightX) * 4;
      for (let c = 0; c < 3; c += 1) {
        const value =
          centerWeight * source[here + c] -
          amount * (source[up + c] + source[down + c] + source[left + c] + source[right + c]);
        data[here + c] = clampByte(value);
      }
    }
  }
  return image;
}

export function applySaturation(image, adjust) {
  const scale = saturationScale(adjust);
  if (scale === 0) return image;
  const { data } = image;
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const max = Math.max(r, g, b);
    if (r !== max) data[i] = clampByte(r + (max - r) * scale);
    if (g !== max) data[i + 1] = clampByte(g + (max - g) * scale);
    if (b !== max) data[i + 2] = clampByte(b + (max - b) * scale);
  }
  return image;
}

export function applyNoise(image, adjust, rng = Math.random) {
  const range = noiseRange(adjust);
  if (range === 0) return image;
  const { data } = image;
  for (let i = 0; i < data.length; i += 4) {
    const offset = rng() * 2 * range - range;
    data[i] = clampByte(data[i] + offset);
    data[i + 1] = clampByte(data[i + 1] + offset);
    data[i + 2] = clampByte(data[i + 2] + offset);
  }
  return image;
}

/** Apply all non-zero filters in the reference order: brightness → contrast → sharpen → saturation → noise. */
export function applyFilters(image, filters, rng = Math.random) {
  if (!filters) return image;
  if (filters.brightness !== undefined && filters.brightness !== 0) {
    applyBrightness(image, filters.brightness);
  }
  if (filters.contrast !== undefined && filters.contrast !== 0) {
    applyContrast(image, filters.contrast);
  }
  if (filters.sharpen !== undefined && filters.sharpen !== 0) {
    applySharpen(image, filters.sharpen);
  }
  if (filters.saturation !== undefined && filters.saturation !== 0) {
    applySaturation(image, filters.saturation);
  }
  if (filters.noise !== undefined && filters.noise !== 0) {
    applyNoise(image, filters.noise, rng);
  }
  return image;
}

// ---------------------------------------------------------------------------
// Bulge math (glfx.js `bulgePinch` equivalent)

function mix(a, b, t) {
  return a + (b - a) * t;
}

/**
 * Inverse-map an output pixel coordinate through one glfx `bulgePinch` pass.
 * Coordinates are canvas pixels; radius is in pixels; strength is clamped to [-1, 1].
 */
export function bulgeWarpPoint(px, py, cx, cy, radius, strength) {
  const s = clamp(strength, -1, 1);
  let dx = px - cx;
  let dy = py - cy;
  if (radius > 0 && s !== 0) {
    const distance = Math.hypot(dx, dy);
    if (distance < radius) {
      if (distance < 1e-9) return { x: cx, y: cy };
      const percent = distance / radius;
      let scale;
      if (s > 0) {
        // smoothstep(0.0, radius / distance, percent)
        const edge = radius / distance;
        const t = clamp(percent / edge, 0, 1);
        const smooth = t * t * (3 - 2 * t);
        scale = mix(1, smooth, s * 0.75);
      } else {
        const factor = Math.pow(percent, 1 + s * 0.75) * (radius / distance);
        scale = mix(1, factor, 1 - percent);
      }
      dx *= scale;
      dy *= scale;
    }
  }
  return { x: cx + dx, y: cy + dy };
}

/** Bilinear sample at pixel-centre coordinates (pixel i has centre i + 0.5). Clamps at edges. */
export function sampleBilinear(data, width, height, x, y, out, outOffset = 0) {
  const fx = clamp(x - 0.5, 0, width - 1, 0);
  const fy = clamp(y - 0.5, 0, height - 1, 0);
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const x1 = Math.min(width - 1, x0 + 1);
  const y1 = Math.min(height - 1, y0 + 1);
  const tx = fx - x0;
  const ty = fy - y0;
  const i00 = (y0 * width + x0) * 4;
  const i10 = (y0 * width + x1) * 4;
  const i01 = (y1 * width + x0) * 4;
  const i11 = (y1 * width + x1) * 4;
  for (let c = 0; c < 4; c += 1) {
    const top = data[i00 + c] + (data[i10 + c] - data[i00 + c]) * tx;
    const bottom = data[i01 + c] + (data[i11 + c] - data[i01 + c]) * tx;
    const value = top + (bottom - top) * ty;
    out[outOffset + c] = c === 3 ? clampByte(value) : clampByte(value);
  }
  return out;
}

/**
 * Apply a sequence of bulge passes to `image` (in-place).
 * Passes compose exactly like successive glfx calls: pass n is sampled first,
 * then n-1 … 1, then the source image.
 */
export function applyBulge(image, passes) {
  const active = Array.isArray(passes)
    ? passes.filter((pass) => pass && pass.radius > 0 && pass.strength !== 0)
    : [];
  if (active.length === 0) return image;
  const { data, width, height } = image;
  const source = data.slice ? data.slice() : Array.from(data);
  const out = new Uint8ClampedArray(data.length);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let px = x + 0.5;
      let py = y + 0.5;
      for (let index = active.length - 1; index >= 0; index -= 1) {
        const pass = active[index];
        const mapped = bulgeWarpPoint(px, py, pass.x, pass.y, pass.radius, pass.strength);
        px = mapped.x;
        py = mapped.y;
      }
      sampleBilinear(source, width, height, px, py, out, (y * width + x) * 4);
    }
  }
  if (typeof data.set === "function") data.set(out);
  else for (let i = 0; i < out.length; i += 1) data[i] = out[i];
  return image;
}
