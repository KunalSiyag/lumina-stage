import { assertImage, cloneImage, createImage, type RgbaImage } from '../image/rgba';
import { resizeRgba } from '../image/resize';
import { ALPHA_THRESHOLD } from './alpha';

/** Flat camera-facing (+Z) tangent-space normal RGB: (0, 0, +1). */
export const NEUTRAL_NORMAL_RGB = [128, 128, 255] as const;

export interface NormalVec3 {
  x: number;
  y: number;
  z: number;
}

export interface ConvertNormalOptions {
  /** DirectX Y- convention (`G' = 255 - G`); default false (OpenGL Y+). */
  flipGreen?: boolean;
  /**
   * When true and the raw normal map dimensions differ from the sprite,
   * resample the normal map to match the sprite before converting.
   * Default false (throws RangeError on size mismatch).
   */
  allowResize?: boolean;
}

export interface InflateNormalOptions {
  /**
   * Weight of luminance detail blended with silhouette inflation in [0, 1].
   * 0 = pure silhouette inflation, 1 = pure luminance height. Default 0.25.
   */
  luminanceWeight?: number;
  /** Scale applied to Sobel height gradients before unit normalization. Default 1.0. */
  strength?: number;
  /**
   * Bevel radius in pixels for the spherical inflation profile.
   * Omit to use the silhouette's maximum interior Euclidean distance.
   */
  bevelRadius?: number;
  /** DirectX Y- convention (`G' = 255 - G`); default false (OpenGL Y+). */
  flipGreen?: boolean;
}

export const DEFAULT_INFLATE_OPTIONS: Required<Omit<InflateNormalOptions, 'bevelRadius'>> = {
  luminanceWeight: 0.25,
  strength: 1.0,
  flipGreen: false,
};

/**
 * Decodes an 8-bit normal channel with exact 0 at byte 128.
 * Standard normal references use 128 as neutral zero; naive `255 - 128 = 127` shifts
 * neutral axes off 128 and turns degenerate `(128,128,128)` into a diagonal vector.
 */
export function decodeNormalChannel(byte: number): number {
  return byte <= 128 ? (byte - 128) / 128 : (byte - 128) / 127;
}

/** Encodes a component in [-1, 1] into an 8-bit normal channel (0 -> 128, +1 -> 255, -1 -> 0). */
export function encodeNormalChannel(value: number): number {
  const clamped = value < -1 ? -1 : value > 1 ? 1 : value;
  return Math.round((clamped * 0.5 + 0.5) * 255);
}

/**
 * Converts a Nano Banana 3 camera-space normal map (where left -X is painted red and
 * right +X is teal) into an OpenGL Y+ tangent-space normal map masked by `sprite`'s alpha:
 * inverts red, clamps Z >= 0, renormalizes to unit length, sets alpha-0 pixels to neutral
 * `(128, 128, 255, 0)`, and preserves every pixel's source sprite alpha.
 * With `flipGreen: true`, writes `G' = 255 - G` across every pixel (DirectX Y-) without altering R, B, or A.
 */
export function convertNanoBananaNormal(
  rawNormal: RgbaImage,
  sprite: RgbaImage,
  options: ConvertNormalOptions = {},
): RgbaImage {
  assertImage(rawNormal);
  assertImage(sprite);

  const flipGreen = options.flipGreen ?? false;
  let source = rawNormal;
  if (rawNormal.width !== sprite.width || rawNormal.height !== sprite.height) {
    if (!options.allowResize) {
      throw new RangeError(
        `Normal map size ${rawNormal.width}x${rawNormal.height} does not match sprite size ${sprite.width}x${sprite.height}.`,
      );
    }
    source = resizeRgba(rawNormal, sprite.width, sprite.height);
  }

  const out = createImage(sprite.width, sprite.height);
  const srcData = source.data;
  const spriteData = sprite.data;
  const outData = out.data;
  const bgGreen = flipGreen ? 255 - NEUTRAL_NORMAL_RGB[1] : NEUTRAL_NORMAL_RGB[1];

  for (let i = 0; i < outData.length; i += 4) {
    const alpha = spriteData[i + 3]!;
    if (alpha === 0) {
      outData[i] = NEUTRAL_NORMAL_RGB[0];
      outData[i + 1] = bgGreen;
      outData[i + 2] = NEUTRAL_NORMAL_RGB[2];
      outData[i + 3] = 0;
      continue;
    }

    let nx = -decodeNormalChannel(srcData[i]!);
    let ny = decodeNormalChannel(srcData[i + 1]!);
    let nz = decodeNormalChannel(srcData[i + 2]!);
    if (nz < 0) nz = 0;

    const len = Math.sqrt(nx * nx + ny * ny + nz * nz);
    if (len < 1e-6) {
      nx = 0;
      ny = 0;
      nz = 1;
    } else {
      nx /= len;
      ny /= len;
      nz /= len;
    }

    const r = encodeNormalChannel(nx);
    const g = encodeNormalChannel(ny);
    const b = encodeNormalChannel(nz);
    outData[i] = r;
    outData[i + 1] = flipGreen ? 255 - g : g;
    outData[i + 2] = b;
    outData[i + 3] = alpha;
  }

  return out;
}

/** Returns a copy of `normalMap` with `G' = 255 - G` on every pixel; R, B, and A are untouched. */
export function flipNormalGreen(normalMap: RgbaImage): RgbaImage {
  assertImage(normalMap);
  const out = cloneImage(normalMap);
  const { data } = out;
  for (let i = 1; i < data.length; i += 4) {
    data[i] = 255 - data[i]!;
  }
  return out;
}

// Well below Number.MAX_SAFE_INTEGER so squared-distance parabola arithmetic stays exact in Float64,
// yet far above any possible image squared distance (2 * 65536^2 < 9e9).
const EDT_INF = 1e12;

/**
 * Exact 1D squared Euclidean distance transform (Felzenszwalb & Huttenlocher, 2012).
 * Entries with `f[q] >= EDT_INF` mean "no zero at q" and never become parabola bases, so a line
 * may carry them anywhere, including both ends; a line without a single zero stays all-INF. With
 * the virtual exterior border the ends are always 0, which guarantees at least one base per line.
 */
function edt1d(
  f: Float64Array,
  n: number,
  out: Float64Array,
  v: Int32Array,
  z: Float64Array,
): void {
  let k = 0;
  v[0] = 0;
  z[0] = -Infinity;
  z[1] = Infinity;

  for (let q = 1; q < n; q += 1) {
    const fq = f[q]!;
    if (fq >= EDT_INF) continue;
    let s: number;
    while (true) {
      const r = v[k]!;
      s = (fq + q * q - (f[r]! + r * r)) / (2 * (q - r));
      if (s <= z[k]!) {
        k -= 1;
      } else {
        break;
      }
    }
    k += 1;
    v[k] = q;
    z[k] = s;
    z[k + 1] = Infinity;
  }

  k = 0;
  for (let q = 0; q < n; q += 1) {
    while (z[k + 1]! < q) k += 1;
    const r = v[k]!;
    const dx = q - r;
    out[q] = dx * dx + f[r]!;
  }
}

export interface DistanceTransformOptions {
  /**
   * Count a 1-pixel virtual border outside the image as exterior (the default), so a mask that
   * touches the image edge still measures a finite distance there. `false` keeps the image edge
   * solid: a region that reaches the border has no exterior beyond it.
   */
  virtualBorder?: boolean;
}

/**
 * Exact O(W*H) Euclidean distance from each foreground pixel (`mask[i] !== 0`) to the nearest
 * exterior pixel (`mask[i] === 0`) or, with the default virtual border, the 1-pixel frame just
 * outside the image.
 */
export function euclideanDistanceTransform(
  mask: Uint8Array,
  width: number,
  height: number,
  options: DistanceTransformOptions = {},
): Float64Array {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new RangeError(`Mask size must be positive integers, got ${width}x${height}.`);
  }
  if (mask.length !== width * height) {
    throw new RangeError(`Mask length ${mask.length} does not match ${width}x${height} = ${width * height}.`);
  }

  const virtualBorder = options.virtualBorder ?? true;
  const pw = virtualBorder ? width + 2 : width;
  const ph = virtualBorder ? height + 2 : height;
  const grid = new Float64Array(pw * ph);
  const tmp = new Float64Array(pw * ph);

  for (let y = 0; y < height; y += 1) {
    const srcRow = y * width;
    const dstRow = virtualBorder ? (y + 1) * pw + 1 : y * pw;
    for (let x = 0; x < width; x += 1) {
      grid[dstRow + x] = mask[srcRow + x] !== 0 ? EDT_INF : 0;
    }
  }

  const maxDim = Math.max(pw, ph);
  const line = new Float64Array(maxDim);
  const lineOut = new Float64Array(maxDim);
  const v = new Int32Array(maxDim);
  const z = new Float64Array(maxDim + 1);

  for (let y = 0; y < ph; y += 1) {
    const off = y * pw;
    for (let x = 0; x < pw; x += 1) line[x] = grid[off + x]!;
    edt1d(line, pw, lineOut, v, z);
    for (let x = 0; x < pw; x += 1) tmp[off + x] = lineOut[x]!;
  }

  for (let x = 0; x < pw; x += 1) {
    for (let y = 0; y < ph; y += 1) line[y] = tmp[y * pw + x]!;
    edt1d(line, ph, lineOut, v, z);
    for (let y = 0; y < ph; y += 1) grid[y * pw + x] = lineOut[y]!;
  }

  const dist = new Float64Array(width * height);
  for (let y = 0; y < height; y += 1) {
    const srcRow = virtualBorder ? (y + 1) * pw + 1 : y * pw;
    const dstRow = y * width;
    for (let x = 0; x < width; x += 1) {
      dist[dstRow + x] = Math.sqrt(grid[srcRow + x]!);
    }
  }
  return dist;
}

/**
 * Deterministic keyless normal-map fallback:
 * 1. Exact Euclidean distance transform of the `alpha >= 16` silhouette.
 * 2. Spherical bevel height profile `R * sqrt(t * (2 - t))` blended with masked Rec. 709 luminance.
 * 3. Separable 3x3 Gaussian smoothing `[1, 2, 1] / 4` followed by 3x3 Sobel to OpenGL Y+ unit normals.
 * 4. Alpha-0 pixels become `(128, 128, 255, 0)` (or G=127 under `flipGreen: true`), and source alpha is preserved.
 */
export function inflateNormalMap(
  sprite: RgbaImage,
  options: InflateNormalOptions = {},
): RgbaImage {
  assertImage(sprite);

  const luminanceWeight = options.luminanceWeight ?? DEFAULT_INFLATE_OPTIONS.luminanceWeight;
  const strength = options.strength ?? DEFAULT_INFLATE_OPTIONS.strength;
  const flipGreen = options.flipGreen ?? DEFAULT_INFLATE_OPTIONS.flipGreen;

  if (!Number.isFinite(luminanceWeight) || luminanceWeight < 0 || luminanceWeight > 1) {
    throw new RangeError(`luminanceWeight must be a finite number in [0, 1], got ${luminanceWeight}.`);
  }
  if (!Number.isFinite(strength) || strength < 0) {
    throw new RangeError(`strength must be a finite non-negative number, got ${strength}.`);
  }
  if (options.bevelRadius !== undefined && (!Number.isFinite(options.bevelRadius) || options.bevelRadius <= 0)) {
    throw new RangeError(`bevelRadius must be a finite positive number, got ${options.bevelRadius}.`);
  }

  const { width, height, data } = sprite;
  const count = width * height;
  const mask = new Uint8Array(count);
  for (let i = 0; i < count; i += 1) {
    mask[i] = data[i * 4 + 3]! >= ALPHA_THRESHOLD ? 1 : 0;
  }

  const dist = euclideanDistanceTransform(mask, width, height);
  let maxDist = 0;
  for (let i = 0; i < count; i += 1) {
    const d = dist[i]!;
    if (d > maxDist) maxDist = d;
  }

  const heightField = new Float64Array(count);
  if (maxDist > 0) {
    const radius = options.bevelRadius ?? maxDist;
    const lumaScale = Math.min(radius, 12);
    const inflateWeight = 1 - luminanceWeight;

    for (let i = 0; i < count; i += 1) {
      if (mask[i] === 0) continue;
      const p = i * 4;
      const t = Math.min(1, dist[i]! / radius);
      const hInflate = radius * Math.sqrt(t * (2 - t));
      const luma = (0.2126 * data[p]! + 0.7152 * data[p + 1]! + 0.0722 * data[p + 2]!) / 255;
      heightField[i] = inflateWeight * hInflate + luminanceWeight * lumaScale * luma;
    }
  }

  const blurH = new Float64Array(count);
  const blur = new Float64Array(count);
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      const left = x > 0 ? heightField[row + x - 1]! : 0;
      const center = heightField[row + x]!;
      const right = x + 1 < width ? heightField[row + x + 1]! : 0;
      blurH[row + x] = (left + 2 * center + right) * 0.25;
    }
  }
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      const up = y > 0 ? blurH[(y - 1) * width + x]! : 0;
      const center = blurH[row + x]!;
      const down = y + 1 < height ? blurH[(y + 1) * width + x]! : 0;
      blur[row + x] = (up + 2 * center + down) * 0.25;
    }
  }

  const out = createImage(width, height);
  const outData = out.data;
  const bgGreen = flipGreen ? 255 - NEUTRAL_NORMAL_RGB[1] : NEUTRAL_NORMAL_RGB[1];
  const sample = (x: number, y: number): number => (x < 0 || x >= width || y < 0 || y >= height ? 0 : blur[y * width + x]!);

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const p = (y * width + x) * 4;
      const alpha = data[p + 3]!;
      if (alpha === 0) {
        outData[p] = NEUTRAL_NORMAL_RGB[0];
        outData[p + 1] = bgGreen;
        outData[p + 2] = NEUTRAL_NORMAL_RGB[2];
        outData[p + 3] = 0;
        continue;
      }

      const tl = sample(x - 1, y - 1);
      const tc = sample(x, y - 1);
      const tr = sample(x + 1, y - 1);
      const ml = sample(x - 1, y);
      const mr = sample(x + 1, y);
      const bl = sample(x - 1, y + 1);
      const bc = sample(x, y + 1);
      const br = sample(x + 1, y + 1);

      const gx = (-tl + tr - 2 * ml + 2 * mr - bl + br) / 8;
      const gy = (-tl - 2 * tc - tr + bl + 2 * bc + br) / 8;
      // Image Y grows downward while OpenGL tangent-space +Y points upward, so ny takes +gy.
      const nx0 = -gx * strength;
      const ny0 = gy * strength;
      const nz0 = 1;
      const len = Math.sqrt(nx0 * nx0 + ny0 * ny0 + nz0 * nz0);

      const r = encodeNormalChannel(nx0 / len);
      const g = encodeNormalChannel(ny0 / len);
      const b = encodeNormalChannel(nz0 / len);
      outData[p] = r;
      outData[p + 1] = flipGreen ? 255 - g : g;
      outData[p + 2] = b;
      outData[p + 3] = alpha;
    }
  }

  return out;
}
