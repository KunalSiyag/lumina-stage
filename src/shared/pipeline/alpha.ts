import { assertImage, cloneImage, type Box, type RgbaImage } from '../image/rgba';

/** Alpha below this is empty, alpha at or above it is content. One rule for every pipeline stage. */
export const ALPHA_THRESHOLD = 16;

export function countContent(image: RgbaImage): number {
  assertImage(image);
  const { data } = image;
  let count = 0;
  for (let i = 3; i < data.length; i += 4) if (data[i]! >= ALPHA_THRESHOLD) count += 1;
  return count;
}

/** Tight box around every content pixel, or null when the image has none. */
export function alphaBounds(image: RgbaImage): Box | null {
  assertImage(image);
  const { width, height, data } = image;
  let x0 = width;
  let y0 = height;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < height; y += 1) {
    const row = y * width * 4 + 3;
    for (let x = 0; x < width; x += 1) {
      if (data[row + x * 4]! < ALPHA_THRESHOLD) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      y1 = y;
    }
  }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

export interface AlphaStats {
  /** Pixel count (width x height). */
  total: number;
  /** Alpha exactly 0. */
  transparent: number;
  /** Alpha 1..254. */
  partial: number;
  /** Alpha exactly 255. */
  opaque: number;
  /** Alpha at or above ALPHA_THRESHOLD: what every pipeline stage treats as figure. */
  content: number;
  /** Tight box around the content pixels, or null without any. */
  bounds: Box | null;
}

/** One pass over the alpha channel: how much is empty, soft, solid and content, and where the content sits. */
export function alphaStats(image: RgbaImage): AlphaStats {
  assertImage(image);
  const { width, height, data } = image;
  let transparent = 0;
  let opaque = 0;
  let content = 0;
  let x0 = width;
  let y0 = height;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < height; y += 1) {
    const row = y * width * 4 + 3;
    for (let x = 0; x < width; x += 1) {
      const a = data[row + x * 4]!;
      if (a === 0) transparent += 1;
      else if (a === 255) opaque += 1;
      if (a < ALPHA_THRESHOLD) continue;
      content += 1;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      y1 = y;
    }
  }
  const total = width * height;
  return {
    total,
    transparent,
    partial: total - transparent - opaque,
    opaque,
    content,
    bounds: x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 },
  };
}

/** Lowest content row (the feet of a grounded figure), or -1 when the image has no content. */
export function footRow(image: RgbaImage): number {
  assertImage(image);
  const { width, height, data } = image;
  for (let y = height - 1; y >= 0; y -= 1) {
    const row = y * width * 4 + 3;
    for (let x = 0; x < width; x += 1) if (data[row + x * 4]! >= ALPHA_THRESHOLD) return y;
  }
  return -1;
}

/** Alpha-weighted mean x of the content pixels, measured from the image's left edge to pixel centres. Null without content. */
export function alphaCentroidX(image: RgbaImage): number | null {
  assertImage(image);
  const { width, height, data } = image;
  let weight = 0;
  let moment = 0;
  for (let y = 0; y < height; y += 1) {
    const row = y * width * 4 + 3;
    for (let x = 0; x < width; x += 1) {
      const a = data[row + x * 4]!;
      if (a < ALPHA_THRESHOLD) continue;
      weight += a;
      moment += a * (x + 0.5);
    }
  }
  return weight === 0 ? null : moment / weight;
}

/** How many pixels carry each alpha value 0..255. */
export function alphaHistogram(image: RgbaImage): Uint32Array {
  assertImage(image);
  const histogram = new Uint32Array(256);
  const { data } = image;
  for (let i = 3; i < data.length; i += 4) histogram[data[i]!]! += 1;
  return histogram;
}

/** True when any pixel is neither fully transparent nor fully opaque. */
export function hasPartialAlpha(image: RgbaImage): boolean {
  assertImage(image);
  const { data } = image;
  for (let i = 3; i < data.length; i += 4) {
    const a = data[i]!;
    if (a > 0 && a < 255) return true;
  }
  return false;
}

/** A copy in which every pixel under the threshold is exactly [0, 0, 0, 0]; the rest is untouched. */
export function clearFaintAlpha(image: RgbaImage): RgbaImage {
  const out = cloneImage(image);
  const { data } = out;
  for (let i = 3; i < data.length; i += 4) {
    if (data[i]! < ALPHA_THRESHOLD) data.fill(0, i - 3, i + 1);
  }
  return out;
}
