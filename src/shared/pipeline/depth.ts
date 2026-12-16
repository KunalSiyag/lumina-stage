import { assertImage, createImage, type RgbaImage } from '../image/rgba';
import { euclideanDistanceTransform } from './normals';

/** How a depth image encodes z: the five stage sets pack 24-bit depth into RGB, the meadow sample is 8-bit grey. */
export type DepthMode = 'rgb24' | 'gray8';

export interface DepthScale {
  mode: DepthMode;
  /** z of the encoded zero (the nearest end of the scale). */
  zMin: number;
  /** z of the encoded maximum (the farthest end of the scale). */
  zMax: number;
}

export interface DepthMap {
  width: number;
  height: number;
  /** z per pixel in row-major order; smaller z is nearer. Float32, one value per pixel. */
  values: Float32Array;
  mode: DepthMode;
  zMin: number;
  zMax: number;
  /** Smallest and largest z actually present in the map. */
  min: number;
  max: number;
}

/** 0x000000..0xFFFFFF of an rgb24 depth pixel, the same packing the stage's own decoder reads. */
const RGB24_MAX = 0xffffff;

/**
 * Decodes a depth image into z values on its manifest scale: `rgb24` reads
 * `z = zMin + ((R<<16 | G<<8 | B) / 0xFFFFFF) * (zMax - zMin)`, `gray8` reads the red channel as
 * `z = zMin + (R / 255) * (zMax - zMin)` (0 is the nearest, 255 the farthest). The alpha channel
 * carries no depth information and is ignored. Buffers whose length does not match
 * `width * height * 4` are rejected instead of silently reading out of bounds.
 */
export function decodeDepthMap(image: RgbaImage, scale: DepthScale): DepthMap {
  assertImage(image);
  if (scale.mode !== 'rgb24' && scale.mode !== 'gray8') {
    throw new RangeError(`Unknown depth mode "${String(scale.mode)}"; expected "rgb24" or "gray8".`);
  }
  if (!Number.isFinite(scale.zMin) || !Number.isFinite(scale.zMax) || scale.zMax <= scale.zMin) {
    throw new RangeError(`Depth scale needs finite zMin < zMax, got zMin ${scale.zMin} and zMax ${scale.zMax}.`);
  }
  const { width, height, data } = image;
  const count = width * height;
  const values = new Float32Array(count);
  const span = scale.zMax - scale.zMin;
  let min = Infinity;
  let max = -Infinity;
  if (scale.mode === 'rgb24') {
    for (let i = 0; i < count; i += 1) {
      const p = i * 4;
      const q = (data[p]! << 16) | (data[p + 1]! << 8) | data[p + 2]!;
      values[i] = scale.zMin + (q / RGB24_MAX) * span;
      const z = values[i]!;
      if (z < min) min = z;
      if (z > max) max = z;
    }
  } else {
    for (let i = 0; i < count; i += 1) {
      values[i] = scale.zMin + (data[i * 4]! / 255) * span;
      const z = values[i]!;
      if (z < min) min = z;
      if (z > max) max = z;
    }
  }
  return { width, height, values, mode: scale.mode, zMin: scale.zMin, zMax: scale.zMax, min, max };
}

export interface DepthBandOptions {
  /** Band count, ordered near to far. Default 4. */
  bands?: number;
  /**
   * Feather width in pixels at band boundaries; 0 is the hard cut. Alpha ramps from 0 at the first
   * pixel outside a band to 255 at `feather` pixels inside, so intermediate alpha never reaches
   * farther than the declared width. Default 4.
   */
  feather?: number;
  /**
   * Explicit z range the bands are cut from; default the depth map's own [min, max]. Pixels nearer
   * than `zNear` join the nearest band and pixels farther than `zFar` join the farthest band, so
   * every pixel belongs to exactly one band. A constant map (its own min and max equal) puts every
   * pixel in the nearest band.
   */
  zNear?: number;
  zFar?: number;
}

export const DEFAULT_DEPTH_BAND_OPTIONS = { bands: 4, feather: 4 } as const;

export interface DepthBandLayer {
  /** 0 is the nearest band. */
  index: number;
  /** The band's hard z range. */
  zNear: number;
  zFar: number;
  /** Fraction of the source pixels whose z falls in this band. */
  coverage: number;
  /**
   * Full-size RGBA layer: the source colour inside the band (straight colour, feathered alpha),
   * and [0, 0, 0, 0] outside it.
   */
  image: RgbaImage;
}

export interface DepthBandsResult {
  bands: number;
  feather: number;
  /** The z range the band edges were cut from. */
  zNear: number;
  zFar: number;
  /** Ordered near to far; one entry per band, empty bands included. */
  layers: DepthBandLayer[];
}

/**
 * Splits a colour image into N depth-band layers, near to far. Each layer is a full-size RGBA copy
 * of the source with alpha 255 inside its band, 0 outside, and a feathered ramp only within the
 * declared feather width of a band boundary. The feather is a Euclidean distance transform of the
 * band's hard mask (the image edge counts as inside, so a band that reaches the border stays solid
 * up to the border).
 */
export function splitDepthBands(
  color: RgbaImage,
  depth: DepthMap,
  options: DepthBandOptions = {},
): DepthBandsResult {
  assertImage(color);
  const bands = options.bands ?? DEFAULT_DEPTH_BAND_OPTIONS.bands;
  const feather = options.feather ?? DEFAULT_DEPTH_BAND_OPTIONS.feather;
  if (!Number.isInteger(bands) || bands < 1) {
    throw new RangeError(`Band count must be a positive integer, got ${String(options.bands)}.`);
  }
  if (!Number.isInteger(feather) || feather < 0) {
    throw new RangeError(`Feather must be a non-negative integer of pixels, got ${String(options.feather)}.`);
  }
  if (color.width !== depth.width || color.height !== depth.height) {
    throw new RangeError(
      `Colour and depth dimensions must match, got ${color.width}x${color.height} and ${depth.width}x${depth.height}.`,
    );
  }
  const count = color.width * color.height;
  if (depth.values.length !== count) {
    throw new RangeError(`Depth values length ${depth.values.length} does not match ${color.width}x${color.height}.`);
  }
  const zNear = options.zNear ?? depth.min;
  const zFar = options.zFar ?? depth.max;
  // An explicit range must be a real interval; the auto range may degenerate to a single z (a
  // constant map), in which case every pixel joins the nearest band below.
  const explicit = options.zNear !== undefined || options.zFar !== undefined;
  if (!Number.isFinite(zNear) || !Number.isFinite(zFar) || (explicit ? zFar <= zNear : zFar < zNear)) {
    throw new RangeError(`Band z range needs finite zNear < zFar, got zNear ${zNear} and zFar ${zFar}.`);
  }

  const step = (zFar - zNear) / bands;
  const hard = new Int32Array(count);
  const counts = new Float64Array(bands);
  for (let i = 0; i < count; i += 1) {
    // A constant map (step 0) has no edges to cut, so everything is the nearest band.
    const band = step > 0 ? Math.floor((depth.values[i]! - zNear) / step) : 0;
    const clamped = Math.min(bands - 1, Math.max(0, band));
    hard[i] = clamped;
    counts[clamped] = (counts[clamped] ?? 0) + 1;
  }

  const layers: DepthBandLayer[] = [];
  const mask = new Uint8Array(count);
  for (let b = 0; b < bands; b += 1) {
    for (let i = 0; i < count; i += 1) mask[i] = hard[i] === b ? 1 : 0;
    const dist = feather > 0 ? euclideanDistanceTransform(mask, color.width, color.height, { virtualBorder: false }) : null;
    const image = createImage(color.width, color.height);
    for (let i = 0; i < count; i += 1) {
      const alpha =
        mask[i] === 0 ? 0 : dist === null ? 255 : Math.min(255, Math.round((255 * dist[i]!) / feather));
      const p = i * 4;
      if (alpha === 0) continue; // freshly created images are already [0, 0, 0, 0]
      image.data[p] = color.data[p]!;
      image.data[p + 1] = color.data[p + 1]!;
      image.data[p + 2] = color.data[p + 2]!;
      image.data[p + 3] = alpha;
    }
    layers.push({
      index: b,
      zNear: step > 0 ? zNear + b * step : zNear,
      zFar: step > 0 ? zNear + (b + 1) * step : zFar,
      coverage: counts[b]! / count,
      image,
    });
  }
  return { bands, feather, zNear, zFar, layers };
}
