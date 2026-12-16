import { assertImage, cloneImage, type RgbaImage } from '../image/rgba';
import { ALPHA_THRESHOLD } from './alpha';

/** A plain RGB colour, 0..255 per channel. */
export type Rgb = readonly [number, number, number];

/** Widest-channel distance between a pixel and a key: one number that decides background membership. */
function channelDistance(data: Uint8ClampedArray, p: number, key: Rgb): number {
  const i = p * 4;
  return Math.max(
    Math.abs(data[i]! - key[0]),
    Math.abs(data[i + 1]! - key[1]),
    Math.abs(data[i + 2]! - key[2]),
  );
}

export interface ChromaKeyOptions {
  /**
   * Widest-channel distance from the key within which a pixel counts as background. 0 accepts only
   * the exact key colour. Default 32, which covers the slight noise of a painted or re-encoded key.
   */
  tolerance?: number;
  /** Key override. Default: inferred from the image border (see `detectKeyColour`). */
  key?: Rgb;
  /**
   * Width in pixels of the soft edge band around the removed background whose pixels are un-mixed
   * from the key (partial alpha, subject colour, no fringe). 0 is the hard cut. Default 1.
   */
  edgeBand?: number;
}

export const DEFAULT_CHROMA_OPTIONS = { tolerance: 32, edgeBand: 1 } as const;

/** How far the un-mix search looks past an edge pixel for a clean subject colour to un-mix towards. */
const EDGE_REFERENCE_RADIUS = 4;

function resolveChromaOptions(options: ChromaKeyOptions | undefined): { tolerance: number; edgeBand: number } {
  const tolerance = options?.tolerance ?? DEFAULT_CHROMA_OPTIONS.tolerance;
  const edgeBand = options?.edgeBand ?? DEFAULT_CHROMA_OPTIONS.edgeBand;
  if (!Number.isInteger(tolerance) || tolerance < 0 || tolerance > 255) {
    throw new RangeError(`Tolerance must be a whole number 0..255, got ${String(options?.tolerance)}.`);
  }
  if (!Number.isInteger(edgeBand) || edgeBand < 0) {
    throw new RangeError(`edgeBand must be a whole number of pixels, 0 or more, got ${String(options?.edgeBand)}.`);
  }
  return { tolerance, edgeBand };
}

function validateKey(key: Rgb): void {
  if (key.length !== 3 || key.some((c) => !Number.isInteger(c) || c < 0 || c > 255)) {
    throw new RangeError(`The key must be three 0..255 channels, got ${JSON.stringify(key)}.`);
  }
}

/** Middle value of a sorted sample; the mean of the two middle values when the count is even. */
function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  const raw = sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
  return Math.round(raw);
}

/**
 * The key colour of an opaque cutout source: the per-channel median of the one-pixel border ring.
 * The median absorbs both a noisy painted key and stray subject pixels that touch the border;
 * nothing is hard-coded to magenta or green.
 */
export function detectKeyColour(image: RgbaImage): Rgb {
  assertImage(image);
  const { width, height, data } = image;
  const rs: number[] = [];
  const gs: number[] = [];
  const bs: number[] = [];
  for (let y = 0; y < height; y += 1) {
    const border = y === 0 || y === height - 1;
    for (let x = 0; x < width; x += 1) {
      if (!border && x > 0 && x < width - 1) continue;
      const i = (y * width + x) * 4;
      rs.push(data[i]!);
      gs.push(data[i + 1]!);
      bs.push(data[i + 2]!);
    }
  }
  return [median(rs), median(gs), median(bs)];
}

export interface ChromaKeyResult {
  /** The cutout: exterior background transparent, edges un-mixed, everything else untouched. */
  image: RgbaImage;
  /** The key the cut used. */
  key: Rgb;
  keySource: 'detected' | 'manual';
  tolerance: number;
  /** Pixels of the connected exterior background that became fully transparent. */
  removed: number;
  /** Edge pixels around the background whose alpha and colour were un-mixed from the key. */
  unmixedEdges: number;
}

/**
 * The chroma fallback for sources with no usable alpha. The key comes from the border (or the
 * caller); the background is the region of key-coloured pixels connected to the image border by
 * 4-neighbour steps, so key-coloured regions enclosed by the subject stay opaque. Pixels within
 * `edgeBand` of that background are un-mixed: alpha is the least-squares share of a clean subject
 * colour in the observed mix, and the RGB is that subject colour, which removes the key fringe.
 */
export function chromaCutout(image: RgbaImage, options?: ChromaKeyOptions): ChromaKeyResult {
  assertImage(image);
  const { tolerance, edgeBand } = resolveChromaOptions(options);
  if (options?.key !== undefined) validateKey(options.key);
  const key = options?.key ?? detectKeyColour(image);
  const keySource: 'detected' | 'manual' = options?.key !== undefined ? 'manual' : 'detected';
  const { width, height, data } = image;
  const count = width * height;

  // Connected exterior background: the border seeds a 4-connected flood through key-coloured pixels.
  const isBackground = (p: number): boolean => channelDistance(data, p, key) <= tolerance;
  const exterior = new Uint8Array(count);
  const stack: number[] = [];
  const seed = (p: number): void => {
    if (exterior[p] === 0 && isBackground(p)) {
      exterior[p] = 1;
      stack.push(p);
    }
  };
  for (let x = 0; x < width; x += 1) {
    seed(x);
    seed((height - 1) * width + x);
  }
  for (let y = 1; y < height - 1; y += 1) {
    seed(y * width);
    seed(y * width + width - 1);
  }
  while (stack.length > 0) {
    const p = stack.pop()!;
    const x = p % width;
    const y = (p - x) / width;
    if (x > 0) seed(p - 1);
    if (x < width - 1) seed(p + 1);
    if (y > 0) seed(p - width);
    if (y < height - 1) seed(p + width);
  }

  // Edge band: pixels not removed but within `edgeBand` 4-steps of the removed background.
  const ring = new Uint8Array(count);
  let spread = exterior;
  for (let band = 0; band < edgeBand; band += 1) {
    const next = new Uint8Array(count);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const p = y * width + x;
        if (exterior[p] === 1 || ring[p] === 1) continue;
        const touches =
          (x > 0 && spread[p - 1] === 1) ||
          (x < width - 1 && spread[p + 1] === 1) ||
          (y > 0 && spread[p - width] === 1) ||
          (y < height - 1 && spread[p + width] === 1);
        if (touches) {
          ring[p] = 1;
          next[p] = 1;
        }
      }
    }
    spread = next;
  }

  const findEdgeReference = (x: number, y: number): Rgb | null => {
    for (let d = 1; d <= EDGE_REFERENCE_RADIUS; d += 1) {
      for (let dy = -d; dy <= d; dy += 1) {
        const ny = y + dy;
        if (ny < 0 || ny >= height) continue;
        for (let dx = -d; dx <= d; dx += 1) {
          if (dx !== d && dx !== -d && dy !== d && dy !== -d) continue; // the Chebyshev ring at distance d only
          const nx = x + dx;
          if (nx < 0 || nx >= width) continue;
          const q = ny * width + nx;
          // The reference must be clean subject: not removed, not another edge pixel, not key-coloured.
          if (exterior[q] === 1 || ring[q] === 1 || channelDistance(data, q, key) <= tolerance) continue;
          const i = q * 4;
          return [data[i]!, data[i + 1]!, data[i + 2]!];
        }
      }
    }
    return null;
  };

  const out = cloneImage(image);
  let removed = 0;
  for (let p = 0; p < count; p += 1) {
    if (exterior[p] !== 1) continue;
    out.data.fill(0, p * 4, p * 4 + 4);
    removed += 1;
  }

  let unmixedEdges = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const p = y * width + x;
      if (exterior[p] === 1 || ring[p] === 0) continue;
      const reference = findEdgeReference(x, y);
      if (reference === null) continue; // nothing clean nearby: leave the pixel as it is
      const i = p * 4;
      const observed: Rgb = [data[i]!, data[i + 1]!, data[i + 2]!];
      let numerator = 0;
      let denominator = 0;
      for (let ch = 0; ch < 3; ch += 1) {
        numerator += (observed[ch]! - key[ch]!) * (reference[ch]! - key[ch]!);
        denominator += (reference[ch]! - key[ch]!) ** 2;
      }
      if (denominator < 1) continue; // the reference is itself key-coloured
      // The observed colour is treated as a mix of key and reference; solve for the reference share.
      const alpha = Math.min(1, Math.max(0, numerator / denominator));
      unmixedEdges += 1;
      if (alpha < 1 / 255) {
        out.data.fill(0, i, i + 4);
        continue;
      }
      for (let ch = 0; ch < 3; ch += 1) {
        out.data[i + ch] = Math.min(255, Math.max(0, Math.round(key[ch]! + (observed[ch]! - key[ch]!) / alpha)));
      }
      out.data[i + 3] = Math.round(alpha * 255);
    }
  }

  return { image: out, key, keySource, tolerance, removed, unmixedEdges };
}

export type CutoutPath = 'alpha' | 'chroma';

/** The chroma fallback `cutout` runs when the source has no usable alpha; injectable so tests can watch it. */
export type CutoutFallback = (image: RgbaImage, options?: ChromaKeyOptions) => ChromaKeyResult;

export interface CutoutOptions extends ChromaKeyOptions {
  /** Injectable chroma fallback; default `chromaCutout`. */
  fallback?: CutoutFallback;
}

export interface CutoutResult {
  /** The cutout. The source is never modified. */
  image: RgbaImage;
  /** Which path produced the image. */
  path: CutoutPath;
  /** The key colour the chroma path used; null when the alpha path handled the image. */
  key: Rgb | null;
  /** Pixels turned fully transparent. */
  removed: number;
  /** Edge pixels un-mixed from the key (chroma path only, else 0). */
  unmixedEdges: number;
}

/**
 * True when any pixel is not fully opaque. That is the decided "usable alpha" rule: an image with
 * even one transparent or partial pixel is treated as carrying a real alpha channel, and the chroma
 * path is never run on it.
 */
export function hasUsableAlpha(image: RgbaImage): boolean {
  assertImage(image);
  for (let i = 3; i < image.data.length; i += 4) if (image.data[i]! < 255) return true;
  return false;
}

/**
 * Cuts a subject out of one image, alpha first. A source with usable alpha keeps its own alpha
 * untouched except that pixels under the pipeline's empty threshold (alpha < 16) are cleared; the
 * chroma fallback never runs and colour is never used to remove anything. Only a fully opaque
 * source falls back to `chromaCutout`.
 */
export function cutout(image: RgbaImage, options?: CutoutOptions): CutoutResult {
  assertImage(image);
  if (hasUsableAlpha(image)) {
    const out = cloneImage(image);
    let removed = 0;
    for (let i = 3; i < out.data.length; i += 4) {
      if (out.data[i]! >= ALPHA_THRESHOLD) continue;
      out.data.fill(0, i - 3, i + 1);
      removed += 1;
    }
    return { image: out, path: 'alpha', key: null, removed, unmixedEdges: 0 };
  }
  const fallback = options?.fallback ?? chromaCutout;
  const chromaOptions: ChromaKeyOptions = {};
  if (options?.tolerance !== undefined) chromaOptions.tolerance = options.tolerance;
  if (options?.key !== undefined) chromaOptions.key = options.key;
  if (options?.edgeBand !== undefined) chromaOptions.edgeBand = options.edgeBand;
  const done = fallback(image, chromaOptions);
  return { image: done.image, path: 'chroma', key: done.key, removed: done.removed, unmixedEdges: done.unmixedEdges };
}
