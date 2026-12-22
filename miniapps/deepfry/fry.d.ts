// Type declarations for fry.js (pure state and pipeline helpers for the Deep Fryer).

export const MAX_WIDTH: number;

export type FilterKey = "brightness" | "contrast" | "sharpen" | "saturation" | "noise";
export const FILTER_ORDER: readonly FilterKey[];

export interface SliderSpec {
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly default: number;
}

export const FILTER_SPECS: Readonly<Record<FilterKey, SliderSpec>>;
export const JPEG_SPECS: Readonly<{
  repetitions: SliderSpec;
  quality: SliderSpec;
}>;
export const BULGE_SPECS: Readonly<{
  strength: SliderSpec;
  radius: SliderSpec;
}>;
export const DEFAULT_OUTPUT_QUALITY: number;
export const QUALITY_JITTER: number;

export interface Filters {
  brightness: number;
  contrast: number;
  sharpen: number;
  saturation: number;
  noise: number;
}

export interface JpegSettings {
  before: boolean;
  after: boolean;
  repetitions: number;
  quality: number;
}

export interface BulgeSettings {
  enabled: boolean;
  strength: number;
  radius: number;
}

export interface NubOverride {
  strength: number;
  radius: number;
}

export interface Nub {
  id: string;
  x: number;
  y: number;
  override: NubOverride | null;
}

export interface FrySettings {
  filters: Filters;
  jpeg: JpegSettings;
  bulge: BulgeSettings;
  nubs: Nub[];
}

export interface EffectiveNubValues {
  strength: number;
  radius: number;
  overridden: boolean;
}

export interface BulgePass {
  id: string;
  x: number;
  y: number;
  radius: number;
  strength: number;
}

export interface EdgeTearRect {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
  dx: number;
  dy: number;
  dw: number;
  dh: number;
}

export interface CanvasSize {
  width: number;
  height: number;
}

export interface ImageDataLike {
  data: Uint8ClampedArray | number[];
  width: number;
  height: number;
}

export function createDefaultFilters(): Filters;
export function createDefaultJpeg(): JpegSettings;
export function createDefaultBulge(): BulgeSettings;
export function createDefaultSettings(): FrySettings;
export function cloneSettings(settings: FrySettings): FrySettings;
export function clamp(value: number, min: number, max: number, fallback?: number): number;
export function clampToSpec(value: number, spec: SliderSpec): number;

export function effectiveNubValues(nub: Nub, bulge: BulgeSettings): EffectiveNubValues;
export function addNub(settings: FrySettings, nub: { id: string; x: number; y: number; override?: NubOverride | null }): FrySettings;
export function moveNub(settings: FrySettings, id: string, x: number, y: number): FrySettings;
export function removeNub(settings: FrySettings, id: string): FrySettings;
export function findNub(settings: FrySettings, id: string): Nub | null;
export function setNubOverrideEnabled(settings: FrySettings, id: string, enabled: boolean): FrySettings;
export function clearNubOverride(settings: FrySettings, id: string): FrySettings;
export function setNubOverrideValue(
  settings: FrySettings,
  id: string,
  field: "strength" | "radius",
  value: number,
): FrySettings;
export function setBulgeGlobals(settings: FrySettings, patch?: Partial<BulgeSettings>): FrySettings;
export function resetSettings(): FrySettings;
export function resolveBulgePasses(settings: FrySettings, width: number, height: number): BulgePass[];

export function jitterQuality(quality: number, random?: number): number;
export function outputQuality(settings: FrySettings): number;
export function edgeTearRects(width: number, height: number): EdgeTearRect[];
export function fitCanvasSize(imageWidth: number, imageHeight: number, maxWidth?: number): CanvasSize;

export function brightnessDelta(adjust: number): number;
export function contrastFactor(adjust: number): number;
export function saturationScale(adjust: number): number;
export function sharpenAmount(amount: number): number;
export function noiseRange(adjust: number): number;
export function clampByte(value: number): number;
export function applyBrightness(image: ImageDataLike, adjust: number): ImageDataLike;
export function applyContrast(image: ImageDataLike, adjust: number): ImageDataLike;
export function applySharpen(image: ImageDataLike, amountValue: number): ImageDataLike;
export function applySaturation(image: ImageDataLike, adjust: number): ImageDataLike;
export function applyNoise(image: ImageDataLike, adjust: number, rng?: () => number): ImageDataLike;
export function applyFilters(image: ImageDataLike, filters: Filters, rng?: () => number): ImageDataLike;

export function bulgeWarpPoint(
  px: number,
  py: number,
  cx: number,
  cy: number,
  radius: number,
  strength: number,
): { x: number; y: number };
export function sampleBilinear(
  data: Uint8ClampedArray | number[],
  width: number,
  height: number,
  x: number,
  y: number,
  out: Uint8ClampedArray | number[],
  outOffset?: number,
): Uint8ClampedArray | number[];
export function applyBulge(image: ImageDataLike, passes: BulgePass[]): ImageDataLike;
