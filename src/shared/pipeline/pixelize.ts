import { assertImage, createImage, type RgbaImage } from '../image/rgba';
import type { Rgb } from './chroma';

/**
 * The pixel-art pass (library/pipeline.md §6). One grid and one palette per CHARACTER:
 * detection pools every frame in a single pass, the palette is built once from the
 * visible blocks of all frames, and dither patterns are indexed by output-pixel
 * coordinates inside each frame so identical frames stay identical.
 */

/** The native pixel size of a pixel-art character: one step on each axis. */
export interface PixelGrid {
  x: number;
  y: number;
}

/** One character-level lattice detection pass over every frame of a character. */
export interface GridDetection {
  /** Detected step on both axes; 1 means "no lattice found". */
  x: number;
  y: number;
  /** 0..1: how much the best lattice explains the content beyond its coarser rivals. */
  confidence: number;
  /** True only for a confident lattice with enough evidence windows. */
  reliable: boolean;
  /** Frames the single detection pass consumed. */
  frameCount: number;
  /** Content windows sampled on each axis at the reported grid. */
  windowsX: number;
  windowsY: number;
}

export interface GridDetectOptions {
  /** Largest candidate step. Default 16. */
  maxGrid?: number;
  /** Fraction of content windows that must be single-colour for a step to qualify. Default 0.98. */
  uniformityThreshold?: number;
  /** Minimum content windows per axis before a confident grid may be called reliable. Default 24. */
  minWindows?: number;
  /** Confidence a detected grid needs to be reliable. Default 0.5. */
  reliableConfidence?: number;
}

export type DitherMode = 'off' | 'bayer2' | 'bayer4';

/** Classic ordered-dither threshold matrices, indexed [y % n][x % n]. */
export const BAYER_2X2: readonly (readonly number[])[] = [
  [0, 2],
  [3, 1],
];
export const BAYER_4X4: readonly (readonly number[])[] = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
];

export interface FixedPalette {
  name: string;
  colors: Rgb[];
}

/** The documented 16-colour PICO-8 palette. */
export const PICO_8: FixedPalette = {
  name: 'PICO-8',
  colors: [
    [0, 0, 0],
    [29, 43, 83],
    [126, 37, 83],
    [0, 135, 81],
    [171, 82, 54],
    [95, 87, 79],
    [194, 195, 199],
    [255, 241, 232],
    [255, 0, 77],
    [255, 163, 0],
    [255, 236, 39],
    [0, 228, 54],
    [41, 173, 255],
    [131, 118, 156],
    [255, 119, 168],
    [255, 204, 170],
  ],
};

/** Fixed palettes the pixel pass can be told to use by key. */
export const FIXED_PALETTES: Readonly<Record<string, FixedPalette>> = { 'pico-8': PICO_8 };

export interface PixelizeOptions {
  /** Manual grid override; always wins over detection. A number means the same step on both axes. */
  grid?: number | PixelGrid;
  /** 'auto' (OKLab k-means, default), a FIXED_PALETTES key like 'pico-8', or explicit colours. */
  palette?: 'auto' | string | Rgb[];
  /** Colour limit of the automatic palette. Default 8. */
  paletteSize?: number;
  /** Ordered dithering mode, off by default. */
  dither?: DitherMode;
  /** Per-channel RGB amplitude the dither offset may reach. Default 32. */
  ditherStrength?: number;
  /** Options for the detection pass used when no manual grid is given. */
  detect?: GridDetectOptions;
}

export const DEFAULT_PIXELIZE_OPTIONS = Object.freeze({
  palette: 'auto',
  paletteSize: 8,
  dither: 'off',
  ditherStrength: 32,
}) as { palette: 'auto'; paletteSize: number; dither: DitherMode; ditherStrength: number };

export interface PixelizeResult {
  /** Native-resolution outputs: ceil(w / grid.x) x ceil(h / grid.y) per frame. */
  frames: RgbaImage[];
  grid: PixelGrid;
  gridSource: 'manual' | 'detected';
  /** The detection pass, when the grid came from detection rather than a manual override. */
  detection: GridDetection | null;
  /** The one palette shared by every frame. */
  palette: Rgb[];
  paletteSource: 'auto' | 'fixed' | 'manual';
  paletteName: string | null;
  dither: DitherMode;
}

// ------------------------------------------------------------------ OKLab (published formulas)

const LINEAR_CUTOFF = 0.04045;
const SRGB_CUTOFF = 0.0031308;

function srgbToLinear(v: number): number {
  const c = v / 255;
  return c <= LINEAR_CUTOFF ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function byteClamp(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : v;
}

/** sRGB bytes -> OKLab. The palette space of the pixel pass: perceptual nearest-colour matching. */
export function rgbToOklab(rgb: Rgb): [number, number, number] {
  const r = rgb[0]!;
  const g = rgb[1]!;
  const b = rgb[2]!;
  if (![r, g, b].every((v) => Number.isInteger(v) && v >= 0 && v <= 255)) {
    throw new RangeError(`OKLab conversion needs integer 0..255 channels, got ${JSON.stringify(rgb)}.`);
  }
  const R = srgbToLinear(r);
  const G = srgbToLinear(g);
  const B = srgbToLinear(b);
  const l = 0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B;
  const m = 0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B;
  const s = 0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B;
  const l_ = Math.cbrt(l);
  const m_ = Math.cbrt(m);
  const s_ = Math.cbrt(s);
  return [
    0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_,
    1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_,
    0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_,
  ];
}

/** OKLab -> sRGB bytes; colours outside the sRGB cube are clamped back into it. */
export function oklabToRgb(lab: readonly [number, number, number]): Rgb {
  const L = lab[0]!;
  const a = lab[1]!;
  const b = lab[2]!;
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.291485548 * b;
  const l = l_ ** 3;
  const m = m_ ** 3;
  const s = s_ ** 3;
  const encode = (linear: number): number => {
    const v = linear <= SRGB_CUTOFF ? 12.92 * linear : 1.055 * linear ** (1 / 2.4) - 0.055;
    return Math.round(Math.min(1, Math.max(0, v)) * 255);
  };
  return [
    encode(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    encode(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    encode(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  ];
}

// ------------------------------------------------------------------ packed RGB helpers

function packRgb(r: number, g: number, b: number): number {
  return ((r << 16) | (g << 8) | b) >>> 0;
}

function unpackRgb(packed: number): [number, number, number] {
  return [(packed >> 16) & 0xff, (packed >> 8) & 0xff, packed & 0xff];
}

// ------------------------------------------------------------------ grid detection

const DETECT_DEFAULTS = { maxGrid: 16, uniformityThreshold: 0.98, minWindows: 24, reliableConfidence: 0.5 };

/**
 * Detects the pixel lattice of a character in ONE pooled pass over every frame. A step g
 * qualifies when (almost) every g-wide, origin-anchoured content window is single-colour
 * on both axes; the largest qualifying step wins. Confidence subtracts the best coarser
 * NON-multiple step (a uniform non-multiple contradicts the lattice; divisors and multiples
 * of g are consistent with it, so they never count against it).
 */
export function detectGrid(frames: readonly RgbaImage[], options?: GridDetectOptions): GridDetection {
  if (!Array.isArray(frames) || frames.length === 0) {
    throw new RangeError('Grid detection needs at least one frame.');
  }
  for (const frame of frames) assertImage(frame);

  const maxGrid = options?.maxGrid ?? DETECT_DEFAULTS.maxGrid;
  const uniformityThreshold = options?.uniformityThreshold ?? DETECT_DEFAULTS.uniformityThreshold;
  const minWindows = options?.minWindows ?? DETECT_DEFAULTS.minWindows;
  const reliableConfidence = options?.reliableConfidence ?? DETECT_DEFAULTS.reliableConfidence;
  if (!Number.isInteger(maxGrid) || maxGrid < 2 || maxGrid > 256) {
    throw new RangeError(`maxGrid must be an integer 2..256, got ${maxGrid}.`);
  }
  if (!Number.isFinite(uniformityThreshold) || uniformityThreshold <= 0 || uniformityThreshold > 1) {
    throw new RangeError(`uniformityThreshold must be within (0, 1], got ${uniformityThreshold}.`);
  }
  if (!Number.isInteger(minWindows) || minWindows < 0) {
    throw new RangeError(`minWindows must be a non-negative integer, got ${minWindows}.`);
  }
  if (!Number.isFinite(reliableConfidence) || reliableConfidence < 0 || reliableConfidence > 1) {
    throw new RangeError(`reliableConfidence must be within [0, 1], got ${reliableConfidence}.`);
  }

  const uniformX = new Float64Array(maxGrid + 1);
  const uniformY = new Float64Array(maxGrid + 1);
  const windowsX = new Int32Array(maxGrid + 1);
  const windowsY = new Int32Array(maxGrid + 1);

  for (let g = 2; g <= maxGrid; g += 1) {
    let uniformHorizontal = 0;
    let totalHorizontal = 0;
    let uniformVertical = 0;
    let totalVertical = 0;
    for (const frame of frames) {
      const { width, height, data } = frame;
      for (let y = 0; y < height; y += 1) {
        const row = y * width * 4;
        for (let x0 = 0; x0 + g <= width; x0 += g) {
          let content = false;
          let uniform = true;
          const base = row + x0 * 4;
          const r0 = data[base]!;
          const g0 = data[base + 1]!;
          const b0 = data[base + 2]!;
          const a0 = data[base + 3]!;
          for (let x = x0; x < x0 + g; x += 1) {
            const i = row + x * 4;
            if (data[i + 3]! >= 16) content = true;
            if (uniform && (data[i]! !== r0 || data[i + 1]! !== g0 || data[i + 2]! !== b0 || data[i + 3]! !== a0)) {
              uniform = false;
            }
          }
          if (!content) continue;
          totalHorizontal += 1;
          if (uniform) uniformHorizontal += 1;
        }
      }
      for (let x = 0; x < width; x += 1) {
        const column = x * 4;
        for (let y0 = 0; y0 + g <= height; y0 += g) {
          let content = false;
          let uniform = true;
          const base = y0 * width * 4 + column;
          const r0 = data[base]!;
          const g0 = data[base + 1]!;
          const b0 = data[base + 2]!;
          const a0 = data[base + 3]!;
          for (let y = y0; y < y0 + g; y += 1) {
            const i = (y * width + x) * 4;
            if (data[i + 3]! >= 16) content = true;
            if (uniform && (data[i]! !== r0 || data[i + 1]! !== g0 || data[i + 2]! !== b0 || data[i + 3]! !== a0)) {
              uniform = false;
            }
          }
          if (!content) continue;
          totalVertical += 1;
          if (uniform) uniformVertical += 1;
        }
      }
    }
    uniformX[g] = totalHorizontal > 0 ? uniformHorizontal / totalHorizontal : 0;
    uniformY[g] = totalVertical > 0 ? uniformVertical / totalVertical : 0;
    windowsX[g] = totalHorizontal;
    windowsY[g] = totalVertical;
  }

  const contradiction = (g: number, uniform: Float64Array, windows: Int32Array): number => {
    let worst = 0;
    for (let m = g + 1; m <= maxGrid; m += 1) {
      if (m % g === 0 || windows[m] === 0) continue;
      if (uniform[m]! > worst) worst = uniform[m]!;
    }
    return worst;
  };
  const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

  let detected = 0;
  for (let g = 2; g <= maxGrid; g += 1) {
    if (windowsX[g] === 0 || windowsY[g] === 0) continue;
    if (uniformX[g]! >= uniformityThreshold && uniformY[g]! >= uniformityThreshold) detected = g;
  }

  if (detected > 0) {
    const confX = clamp01(uniformX[detected]! - contradiction(detected, uniformX, windowsX));
    const confY = clamp01(uniformY[detected]! - contradiction(detected, uniformY, windowsY));
    const confidence = Math.min(confX, confY);
    return {
      x: detected,
      y: detected,
      confidence,
      reliable:
        confidence >= reliableConfidence && windowsX[detected]! >= minWindows && windowsY[detected]! >= minWindows,
      frameCount: frames.length,
      windowsX: windowsX[detected]!,
      windowsY: windowsY[detected]!,
    };
  }

  // No lattice: report the strongest evidence honestly, never as a reliable grid.
  let bestScore = 0;
  let bestG = 0;
  for (let g = 2; g <= maxGrid; g += 1) {
    if (windowsX[g] === 0 || windowsY[g] === 0) continue;
    const score = Math.min(
      clamp01(uniformX[g]! - contradiction(g, uniformX, windowsX)),
      clamp01(uniformY[g]! - contradiction(g, uniformY, windowsY)),
    );
    if (score > bestScore) {
      bestScore = score;
      bestG = g;
    }
  }
  return {
    x: 1,
    y: 1,
    confidence: bestScore,
    reliable: false,
    frameCount: frames.length,
    windowsX: bestG > 0 ? windowsX[bestG]! : 0,
    windowsY: bestG > 0 ? windowsY[bestG]! : 0,
  };
}

// ------------------------------------------------------------------ automatic palette (k-means)

/** Deterministic k-means in OKLab: farthest-point seeding, Lloyd iterations with
 *  compensated means (so a cluster of one colour keeps that colour exactly). */
function kmeans(samples: Float64Array, count: number, k: number): Float64Array {
  const centroids = new Float64Array(3 * k);
  const distance = (a: number, b: number): number => {
    const dL = samples[a]! - samples[b]!;
    const da = samples[a + 1]! - samples[b + 1]!;
    const db = samples[a + 2]! - samples[b + 2]!;
    return dL * dL + da * da + db * db;
  };

  // Seed 0: the sample nearest the global mean (ties keep the first in scan order).
  let meanL = 0;
  let meanA = 0;
  let meanB = 0;
  for (let i = 0; i < count; i += 1) {
    meanL += samples[3 * i]!;
    meanA += samples[3 * i + 1]!;
    meanB += samples[3 * i + 2]!;
  }
  meanL /= count;
  meanA /= count;
  meanB /= count;
  const meanIndex = 3 * count; // scratch: the mean lives right after the samples
  samples[meanIndex] = meanL;
  samples[meanIndex + 1] = meanA;
  samples[meanIndex + 2] = meanB;
  let seed = 0;
  let seedDist = Infinity;
  for (let i = 0; i < count; i += 1) {
    const d = distance(3 * i, meanIndex);
    if (d < seedDist) {
      seedDist = d;
      seed = i;
    }
  }
  centroids[0] = samples[3 * seed]!;
  centroids[1] = samples[3 * seed + 1]!;
  centroids[2] = samples[3 * seed + 2]!;

  // Remaining seeds: the sample farthest from the chosen set (ties keep the first).
  const minDist = new Float64Array(count).fill(Infinity);
  for (let c = 1; c < k; c += 1) {
    const centroidIndex = 3 * (c - 1);
    let far = 0;
    let farDist = -1;
    for (let i = 0; i < count; i += 1) {
      const dL = samples[3 * i]! - centroids[centroidIndex]!;
      const da = samples[3 * i + 1]! - centroids[centroidIndex + 1]!;
      const db = samples[3 * i + 2]! - centroids[centroidIndex + 2]!;
      const d = dL * dL + da * da + db * db;
      if (d < minDist[i]!) minDist[i] = d;
      if (minDist[i]! > farDist) {
        farDist = minDist[i]!;
        far = i;
      }
    }
    centroids[3 * c] = samples[3 * far]!;
    centroids[3 * c + 1] = samples[3 * far + 1]!;
    centroids[3 * c + 2] = samples[3 * far + 2]!;
  }

  const assignment = new Int32Array(count).fill(-1);
  const sums = new Float64Array(3 * k);
  const compensations = new Float64Array(3 * k);
  const members = new Int32Array(k);
  for (let iteration = 0; iteration < 24; iteration += 1) {
    let changed = false;
    for (let i = 0; i < count; i += 1) {
      let bestC = 0;
      let bestD = Infinity;
      for (let c = 0; c < k; c += 1) {
        const dL = samples[3 * i]! - centroids[3 * c]!;
        const da = samples[3 * i + 1]! - centroids[3 * c + 1]!;
        const db = samples[3 * i + 2]! - centroids[3 * c + 2]!;
        const d = dL * dL + da * da + db * db;
        if (d < bestD) {
          bestD = d;
          bestC = c;
        }
      }
      if (assignment[i] !== bestC) {
        assignment[i] = bestC;
        changed = true;
      }
    }
    if (!changed && iteration > 0) break;
    sums.fill(0);
    compensations.fill(0);
    members.fill(0);
    for (let i = 0; i < count; i += 1) {
      const c = assignment[i]!;
      members[c] = members[c]! + 1;
      for (let axis = 0; axis < 3; axis += 1) {
        const x = samples[3 * i + axis]!;
        const s = sums[3 * c + axis]!;
        const t = s + x;
        const j = 3 * c + axis;
        if (Math.abs(s) >= Math.abs(x)) compensations[j] = compensations[j]! + ((s - t) + x);
        else compensations[j] = compensations[j]! + ((x - t) + s);
        sums[j] = t;
      }
    }
    for (let c = 0; c < k; c += 1) {
      if (members[c] === 0) continue; // an empty cluster keeps its previous centroid
      for (let axis = 0; axis < 3; axis += 1) {
        centroids[3 * c + axis] = (sums[3 * c + axis]! + compensations[3 * c + axis]!) / members[c]!;
      }
    }
  }
  return centroids;
}

function buildAutoPalette(visibleColours: readonly number[], paletteSize: number): Rgb[] {
  const unique = new Set(visibleColours);
  const k = Math.min(paletteSize, unique.size);
  if (k <= 0) return [];
  const oklabCache = new Map<number, [number, number, number]>();
  const oklabOf = (packed: number): [number, number, number] => {
    const cached = oklabCache.get(packed);
    if (cached) return cached;
    const lab = rgbToOklab(unpackRgb(packed));
    oklabCache.set(packed, lab);
    return lab;
  };
  // One slot beyond the samples holds the global mean (kmeans scratch space).
  const samples = new Float64Array(visibleColours.length * 3 + 3);
  for (let i = 0; i < visibleColours.length; i += 1) {
    const [L, a, b] = oklabOf(visibleColours[i]!);
    samples[3 * i] = L;
    samples[3 * i + 1] = a;
    samples[3 * i + 2] = b;
  }
  const centroids = kmeans(samples, visibleColours.length, k);
  const colours: Rgb[] = [];
  for (let c = 0; c < k; c += 1) {
    colours.push(oklabToRgb([centroids[3 * c]!, centroids[3 * c + 1]!, centroids[3 * c + 2]!]));
  }
  colours.sort((a, b) => a[0]! - b[0]! || a[1]! - b[1]! || a[2]! - b[2]!);
  return colours.filter((colour, i) => i === 0 || colour.join(',') !== colours[i - 1]!.join(','));
}

// ------------------------------------------------------------------ the pixel-art pass

function normalizeGrid(grid: number | PixelGrid): PixelGrid {
  if (typeof grid === 'number') {
    if (!Number.isInteger(grid) || grid < 1) {
      throw new RangeError(`Grid step must be a positive integer, got ${grid}.`);
    }
    return { x: grid, y: grid };
  }
  if (typeof grid !== 'object' || grid === null) {
    throw new RangeError(`Grid must be a step number or {x, y}, got ${JSON.stringify(grid)}.`);
  }
  const { x, y } = grid;
  if (!Number.isInteger(x) || x < 1 || !Number.isInteger(y) || y < 1) {
    throw new RangeError(`Grid steps must be positive integers, got ${JSON.stringify(grid)}.`);
  }
  return { x, y };
}

function manualPalette(colours: readonly Rgb[]): Rgb[] {
  if (colours.length < 1 || colours.length > 256) {
    throw new RangeError(`A manual palette needs 1..256 colours, got ${colours.length}.`);
  }
  return colours.map((colour) => {
    const r = colour[0]!;
    const g = colour[1]!;
    const b = colour[2]!;
    if (![r, g, b].every((v) => Number.isInteger(v) && v >= 0 && v <= 255)) {
      throw new RangeError(`Palette colours need integer 0..255 channels, got ${JSON.stringify(colour)}.`);
    }
    return [r, g, b];
  });
}

/** Structure pass: per output block, the binarized alpha label and the mean colour of the
 *  original pixels (visible pixels only for opaque blocks, so background colours never
 *  bleed into a silhouette that survives binarization). */
interface BlockPass {
  width: number;
  height: number;
  labels: Uint8Array;
  colours: Int32Array;
}

function blockPass(frame: RgbaImage, grid: PixelGrid): BlockPass {
  const width = Math.ceil(frame.width / grid.x);
  const height = Math.ceil(frame.height / grid.y);
  const labels = new Uint8Array(width * height);
  const colours = new Int32Array(width * height);
  for (let by = 0; by < height; by += 1) {
    for (let bx = 0; bx < width; bx += 1) {
      const x0 = bx * grid.x;
      const y0 = by * grid.y;
      const x1 = Math.min(frame.width, x0 + grid.x);
      const y1 = Math.min(frame.height, y0 + grid.y);
      let n = 0;
      let sumA = 0;
      let allR = 0;
      let allG = 0;
      let allB = 0;
      let visible = 0;
      let visibleR = 0;
      let visibleG = 0;
      let visibleB = 0;
      for (let y = y0; y < y1; y += 1) {
        const row = y * frame.width * 4;
        for (let x = x0; x < x1; x += 1) {
          const i = row + x * 4;
          const r = frame.data[i]!;
          const g = frame.data[i + 1]!;
          const b = frame.data[i + 2]!;
          const a = frame.data[i + 3]!;
          n += 1;
          sumA += a;
          allR += r;
          allG += g;
          allB += b;
          if (a >= 128) {
            visible += 1;
            visibleR += r;
            visibleG += g;
            visibleB += b;
          }
        }
      }
      const index = by * width + bx;
      if (sumA / n >= 128) {
        labels[index] = 1;
        colours[index] = packRgb(Math.round(visibleR / visible), Math.round(visibleG / visible), Math.round(visibleB / visible));
      } else {
        labels[index] = 0;
        colours[index] = packRgb(Math.round(allR / n), Math.round(allG / n), Math.round(allB / n));
      }
    }
  }
  return { width, height, labels, colours };
}

export function pixelizeCharacter(frames: readonly RgbaImage[], options?: PixelizeOptions): PixelizeResult {
  if (!Array.isArray(frames) || frames.length === 0) {
    throw new RangeError('Pixel conversion needs at least one frame.');
  }
  for (const frame of frames) assertImage(frame);

  const gridOption = options?.grid;
  let grid: PixelGrid;
  let gridSource: 'manual' | 'detected';
  let detection: GridDetection | null = null;
  if (gridOption === undefined) {
    detection = detectGrid(frames, options?.detect);
    grid = { x: detection.x, y: detection.y };
    gridSource = 'detected';
  } else {
    grid = normalizeGrid(gridOption);
    gridSource = 'manual';
  }

  const paletteOption = options?.palette ?? DEFAULT_PIXELIZE_OPTIONS.palette;
  const paletteSize = options?.paletteSize ?? DEFAULT_PIXELIZE_OPTIONS.paletteSize;
  if (!Number.isInteger(paletteSize) || paletteSize < 1 || paletteSize > 256) {
    throw new RangeError(`paletteSize must be an integer 1..256, got ${paletteSize}.`);
  }
  const dither = options?.dither ?? DEFAULT_PIXELIZE_OPTIONS.dither;
  if (dither !== 'off' && dither !== 'bayer2' && dither !== 'bayer4') {
    throw new RangeError(`dither must be one of off, bayer2, bayer4, got ${JSON.stringify(dither)}.`);
  }
  const ditherStrength = options?.ditherStrength ?? DEFAULT_PIXELIZE_OPTIONS.ditherStrength;
  if (!Number.isFinite(ditherStrength) || ditherStrength < 0) {
    throw new RangeError(`ditherStrength must be a non-negative number, got ${ditherStrength}.`);
  }

  const passes = frames.map((frame) => blockPass(frame, grid));

  let palette: Rgb[];
  let paletteSource: 'auto' | 'fixed' | 'manual';
  let paletteName: string | null = null;
  if (Array.isArray(paletteOption)) {
    palette = manualPalette(paletteOption);
    paletteSource = 'manual';
  } else if (paletteOption === 'auto') {
    const visible: number[] = [];
    for (const pass of passes) {
      for (let i = 0; i < pass.labels.length; i += 1) {
        if (pass.labels[i] === 1) visible.push(pass.colours[i]!);
      }
    }
    palette = buildAutoPalette(visible, paletteSize);
    paletteSource = 'auto';
  } else {
    const fixed = FIXED_PALETTES[paletteOption];
    if (!fixed) {
      throw new RangeError(`Unknown fixed palette "${paletteOption}". Known: ${Object.keys(FIXED_PALETTES).join(', ')}.`);
    }
    palette = fixed.colors.map((colour) => [colour[0]!, colour[1]!, colour[2]!]);
    paletteSource = 'fixed';
    paletteName = fixed.name;
  }

  const bayer = dither === 'bayer2' ? BAYER_2X2 : dither === 'bayer4' ? BAYER_4X4 : null;
  const bayerSize = bayer ? bayer.length : 0;
  const paletteLabs = palette.map((colour) => rgbToOklab(colour));
  const nearestCache = new Map<number, number>();
  const nearestIndex = (packed: number): number => {
    const cached = nearestCache.get(packed);
    if (cached !== undefined) return cached;
    const [L, a, b] = rgbToOklab(unpackRgb(packed));
    let best = 0;
    let bestDist = Infinity;
    for (let c = 0; c < paletteLabs.length; c += 1) {
      const lab = paletteLabs[c]!;
      const dL = L - lab[0];
      const da = a - lab[1];
      const db = b - lab[2];
      const d = dL * dL + da * da + db * db;
      if (d < bestDist) {
        bestDist = d;
        best = c;
      }
    }
    nearestCache.set(packed, best);
    return best;
  };

  const outputs: RgbaImage[] = [];
  for (const pass of passes) {
    const out = createImage(pass.width, pass.height);
    for (let by = 0; by < pass.height; by += 1) {
      for (let bx = 0; bx < pass.width; bx += 1) {
        const index = by * pass.width + bx;
        const alpha = pass.labels[index] === 1 ? 255 : 0;
        let packed = pass.colours[index]!;
        if (bayer) {
          const cell = bayer[by % bayerSize]![bx % bayerSize]!;
          const offset = (cell + 0.5) / (bayerSize * bayerSize) - 0.5;
          const [r, g, b] = unpackRgb(packed);
          packed = packRgb(
            byteClamp(Math.round(r + offset * ditherStrength)),
            byteClamp(Math.round(g + offset * ditherStrength)),
            byteClamp(Math.round(b + offset * ditherStrength)),
          );
        }
        const [r, g, b] = palette.length > 0 ? palette[nearestIndex(packed)]! : unpackRgb(packed);
        const o = index * 4;
        out.data[o] = r;
        out.data[o + 1] = g;
        out.data[o + 2] = b;
        out.data[o + 3] = alpha;
      }
    }
    outputs.push(out);
  }

  return { frames: outputs, grid, gridSource, detection, palette, paletteSource, paletteName, dither };
}
