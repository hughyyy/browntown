/**
 * MediaRecorder's WebM has no container Duration: the muxer streams clusters and
 * never closes the Segment, so `ffprobe` reports `format.duration` as absent and
 * the server refuses the upload ("That recording has no duration"). This rewrites
 * the EBML Info element with a Duration (`0x4489`) computed from the recorder's
 * own clock, which is exactly what a closed muxer would have written.
 *
 * Only a live-streaming layout is touched: an unknown-size Segment with no
 * SeekHead or Cues (anything else would need offsets rewritten). When the layout
 * is not what this expects, the caller keeps the original blob.
 */

const ID_SEGMENT = 0x18538067;
const ID_SEEK_HEAD = 0x114d9b74;
const ID_INFO = 0x1549a966;
const ID_TIMECODE_SCALE = 0x2ad7b1;
const ID_DURATION = 0x4489;
const ID_CUES = 0x1c53bb6b;

interface Element {
  id: number;
  idLength: number;
  size: number;
  sizeLength: number;
  /** Absolute offset of the element's first byte. */
  start: number;
  /** Absolute offset of the payload's first byte. */
  payload: number;
  /** Absolute offset one past the payload; `bytes.length` for unknown sizes. */
  end: number;
  unknownSize: boolean;
}

/** Reads an EBML variable-length integer; `keepMarker` includes the length marker. */
function readVint(bytes: Uint8Array, offset: number, keepMarker: boolean): [number, number] | null {
  const first = bytes[offset];
  if (first === undefined) return null;
  let mask = 0x80;
  let length = 1;
  while (length <= 8 && (first & mask) === 0) {
    mask >>= 1;
    length += 1;
  }
  if (length > 8) return null;
  let value = keepMarker ? first : first & (mask - 1);
  for (let index = 1; index < length; index += 1) {
    const next = bytes[offset + index];
    if (next === undefined) return null;
    value = value * 256 + next;
  }
  return [value, length];
}

function readElements(bytes: Uint8Array, start: number, limit: number): Element[] {
  const elements: Element[] = [];
  let cursor = start;
  while (cursor < limit) {
    const id = readVint(bytes, cursor, true);
    if (id === null) break;
    const size = readVint(bytes, cursor + id[1], false);
    if (size === null) break;
    const payload = cursor + id[1] + size[1];
    const unknownSize = size[0] >= 2 ** (7 * size[1]) - 1;
    const end = unknownSize ? limit : Math.min(payload + size[0], limit);
    elements.push({
      id: id[0],
      idLength: id[1],
      size: size[0],
      sizeLength: size[1],
      start: cursor,
      payload,
      end,
      unknownSize,
    });
    if (end <= cursor) break;
    cursor = end;
  }
  return elements;
}

/** The minimal EBML size VINT for `value` (the marker bit is part of the first byte). */
function sizeVint(value: number): Uint8Array | null {
  for (let length = 1; length <= 8; length += 1) {
    if (value < 2 ** (7 * length) - 1) {
      const out = new Uint8Array(length);
      let remaining = value;
      for (let index = length - 1; index >= 0; index -= 1) {
        out[index] = remaining & 0xff;
        remaining = Math.floor(remaining / 256);
      }
      out[0] = (out[0] ?? 0) | (0x80 >> (length - 1));
      return out;
    }
  }
  return null;
}

function concat(parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const part of parts) total += part.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

/** Returns patched bytes, or null when this is not a shape we can patch safely. */
export function patchWebmDuration(input: Uint8Array, durationMs: number): Uint8Array | null {
  if (!Number.isFinite(durationMs) || durationMs <= 0) return null;
  const top = readElements(input, 0, input.length);
  const segment = top.find((element) => element.id === ID_SEGMENT);
  if (segment === undefined || !segment.unknownSize) return null;

  const children = readElements(input, segment.payload, input.length);
  if (children.some((element) => element.id === ID_SEEK_HEAD || element.id === ID_CUES)) return null;
  const info = children.find((element) => element.id === ID_INFO);
  if (info === undefined) return null;

  const infoChildren = readElements(input, info.payload, info.end);
  if (infoChildren.some((element) => element.id === ID_DURATION)) return null;

  const scale = infoChildren.find((element) => element.id === ID_TIMECODE_SCALE);
  let timecodeScale = 1_000_000;
  if (scale !== undefined) {
    let value = 0;
    for (let index = scale.payload; index < scale.end; index += 1) {
      value = value * 256 + (input[index] ?? 0);
    }
    if (value > 0) timecodeScale = value;
  }

  const units = (durationMs * 1_000_000) / timecodeScale;
  const durationElement = new Uint8Array(11);
  durationElement[0] = 0x44;
  durationElement[1] = 0x89;
  durationElement[2] = 0x88; // an eight-byte float follows
  new DataView(durationElement.buffer).setFloat64(3, units, false);

  const payload = concat([input.subarray(info.payload, info.end), durationElement]);
  const encodedSize = sizeVint(payload.length);
  if (encodedSize === null) return null;

  const rebuiltInfo = concat([
    input.subarray(info.start, info.start + info.idLength),
    encodedSize,
    payload,
  ]);

  return concat([
    input.subarray(0, info.start),
    rebuiltInfo,
    input.subarray(info.end),
  ]);
}

/** The blob to upload: patched for WebM, untouched for every other container. */
export async function withRecordedDuration(blob: Blob, durationMs: number): Promise<Blob> {
  const type = blob.type.toLowerCase();
  if (!type.includes("webm")) return blob;
  if (typeof blob.arrayBuffer !== "function") return blob;
  try {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const patched = patchWebmDuration(bytes, durationMs);
    if (patched === null) return blob;
    return new Blob([patched.buffer as ArrayBuffer], { type: blob.type });
  } catch {
    return blob;
  }
}
