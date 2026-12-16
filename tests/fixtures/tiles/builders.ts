import { PNG } from 'pngjs';

/*
 * Deterministic seam fixtures for the tile seam check. Only + - * / and Math.imul are used, so the pixels are
 * identical on every machine. Run `node scripts/build-tile-fixtures.mjs` to rewrite the committed PNGs;
 * tests/unit/shared/pipeline/seam.test.ts proves they still match.
 */

export interface RasterImage {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

export const SEAM_FIXTURE_SIZE = { width: 128, height: 96 } as const;

function hash01(ix: number, iy: number, seed: number): number {
  let h = Math.imul(ix, 0x27d4eb2d) ^ Math.imul(iy, 0x165667b1) ^ Math.imul(seed, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

function fade(t: number): number {
  return t * t * (3 - 2 * t);
}

/**
 * Value noise on a lattice of `cell`-pixel cells. With `wrap` the lattice indexes repeat every image period, so the
 * last column flows into the first exactly like any interior neighbour; without it the far edge gets its own values.
 */
function valueNoise(x: number, y: number, cell: number, width: number, height: number, seed: number, wrap: boolean): number {
  const cols = width / cell;
  const rows = height / cell;
  const gx = x / cell;
  const gy = y / cell;
  const x0 = Math.floor(gx);
  const y0 = Math.floor(gy);
  const tx = fade(gx - x0);
  const ty = fade(gy - y0);
  const ix = (i: number) => (wrap ? i % cols : i);
  const iy = (j: number) => (wrap ? j % rows : j);
  const v00 = hash01(ix(x0), iy(y0), seed);
  const v10 = hash01(ix(x0 + 1), iy(y0), seed);
  const v01 = hash01(ix(x0), iy(y0 + 1), seed);
  const v11 = hash01(ix(x0 + 1), iy(y0 + 1), seed);
  const top = v00 + (v10 - v00) * tx;
  const bottom = v01 + (v11 - v01) * tx;
  return top + (bottom - top) * ty;
}

// The pixel-scale octave dominates the difference statistics, so a wrapping fixture scores
// "about 1.0" like a real texture instead of a degenerate near-zero (the wrap boundary of the
// smooth octaves lands on flat lattice nodes, where their slope is zero).
const OCTAVES = [
  { cell: 32, amp: 0.2 },
  { cell: 16, amp: 0.15 },
  { cell: 8, amp: 0.1 },
  { cell: 4, amp: 0.05 },
  { cell: 1, amp: 0.5 },
] as const;

function draw(wrap: boolean): RasterImage {
  const { width, height } = SEAM_FIXTURE_SIZE;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4;
      for (let c = 0; c < 3; c += 1) {
        let v = 0;
        for (const { cell, amp } of OCTAVES) v += amp * valueNoise(x, y, cell, width, height, 17 + c * 101 + cell, wrap);
        let value = 40 + 120 * v;
        // The broken fixture also carries a ramp on both axes, so its outer edges disagree strongly.
        if (!wrap) value += c === 0 ? (90 * x) / (width - 1) : c === 1 ? (90 * y) / (height - 1) : (45 * (x + y)) / (width + height - 2);
        data[i + c] = Math.round(value);
      }
      data[i + 3] = 255;
    }
  }
  return { width, height, data };
}

/** Wraps on both axes: periodic lattice, no ramp. */
export function buildSeamlessWrap(): RasterImage {
  return draw(true);
}

/** Same kind of texture with a deliberate discontinuity at both pairs of outer edges. */
export function buildSeamBroken(): RasterImage {
  return draw(false);
}

export function encodeFixturePng(image: RasterImage): Uint8Array {
  const png = new PNG({ width: image.width, height: image.height });
  png.data.set(image.data);
  return PNG.sync.write(png);
}

export const TILE_FIXTURES = {
  'seamless-wrap.png': buildSeamlessWrap,
  'seam-broken.png': buildSeamBroken,
} as const;
