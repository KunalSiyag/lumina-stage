import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { RgbaImage } from '../../../../src/shared/image/rgba';
import { measureSeams, pairSeamRatio, SEAM_RATIO_LIMIT, seamRatio } from '../../../../src/shared/pipeline/seam';
import { writeEvidence } from '../../../fixtures/evidence';
import { readPng } from '../../../fixtures/synthetic';
import { SEAM_FIXTURE_SIZE, TILE_FIXTURES } from '../../../fixtures/tiles/builders';

const tilesDir = path.resolve(__dirname, '../../../fixtures/tiles');
const demoDir = path.resolve(__dirname, '../../../../public/demo');

/** Independent oracle: plain per-pixel loops in the most literal form of the documented formula. */
function oracle(image: RgbaImage): { seamH: number; baseH: number; seamV: number; baseV: number } {
  const { width: w, height: h, data } = image;
  const px = (x: number, y: number, c: number) => data[(y * w + x) * 4 + c]!;
  let seamH = 0;
  let baseH = 0;
  let seamV = 0;
  let baseV = 0;
  for (let c = 0; c < 3; c += 1) {
    for (let y = 0; y < h; y += 1) {
      seamH += Math.abs(px(0, y, c) - px(w - 1, y, c));
      for (let x = 0; x + 1 < w; x += 1) baseH += Math.abs(px(x + 1, y, c) - px(x, y, c));
    }
    for (let x = 0; x < w; x += 1) {
      seamV += Math.abs(px(x, 0, c) - px(x, h - 1, c));
      for (let y = 0; y + 1 < h; y += 1) baseV += Math.abs(px(x, y + 1, c) - px(x, y, c));
    }
  }
  return { seamH: seamH / (3 * h), baseH: baseH / (3 * h * (w - 1)), seamV: seamV / (3 * w), baseV: baseV / (3 * w * (h - 1)) };
}

describe('tile seam ratio per axis', () => {
  const report: Record<string, unknown> = {};

  it.each(Object.keys(TILE_FIXTURES))('committed fixture %s is exactly what its deterministic builder draws', (name) => {
    const committed = readPng(path.join(tilesDir, name));
    const built = TILE_FIXTURES[name as keyof typeof TILE_FIXTURES]();
    expect([committed.width, committed.height]).toEqual([SEAM_FIXTURE_SIZE.width, SEAM_FIXTURE_SIZE.height]);
    expect(Buffer.from(committed.data).equals(Buffer.from(built.data))).toBe(true);
  });

  it('both fixtures are nonuniform opaque RGBA textures', () => {
    for (const name of Object.keys(TILE_FIXTURES)) {
      const image = readPng(path.join(tilesDir, name));
      const colours = new Set<number>();
      for (let i = 0; i < image.data.length; i += 4) {
        expect(image.data[i + 3]).toBe(255);
        colours.add((image.data[i]! << 16) | (image.data[i + 1]! << 8) | image.data[i + 2]!);
      }
      expect(colours.size).toBeGreaterThan(1000);
    }
  });

  it('accepts seamless-wrap.png with both ratios at most 1.3, each axis judged on its own', () => {
    const image = readPng(path.join(tilesDir, 'seamless-wrap.png'));
    const result = measureSeams(image);
    const want = oracle(image);
    expect(result.horizontal.seam).toBeCloseTo(want.seamH, 9);
    expect(result.horizontal.base).toBeCloseTo(want.baseH, 9);
    expect(result.vertical.seam).toBeCloseTo(want.seamV, 9);
    expect(result.vertical.base).toBeCloseTo(want.baseV, 9);
    expect(result.horizontal.ratio).toBeCloseTo(want.seamH / want.baseH, 9);
    expect(result.vertical.ratio).toBeCloseTo(want.seamV / want.baseV, 9);
    expect(result.horizontal.ratio).toBeLessThanOrEqual(SEAM_RATIO_LIMIT);
    expect(result.vertical.ratio).toBeLessThanOrEqual(SEAM_RATIO_LIMIT);
    expect(result.horizontal.pass).toBe(true);
    expect(result.vertical.pass).toBe(true);
    expect(result.seamless).toBe(true);
    report['seamless-wrap.png'] = { size: [image.width, image.height], ...result };
  });

  it('rejects seam-broken.png with both ratios above 1.3, each axis judged on its own', () => {
    const image = readPng(path.join(tilesDir, 'seam-broken.png'));
    const result = measureSeams(image);
    const want = oracle(image);
    expect(result.horizontal.ratio).toBeCloseTo(want.seamH / want.baseH, 9);
    expect(result.vertical.ratio).toBeCloseTo(want.seamV / want.baseV, 9);
    expect(result.horizontal.ratio).toBeGreaterThan(SEAM_RATIO_LIMIT);
    expect(result.vertical.ratio).toBeGreaterThan(SEAM_RATIO_LIMIT);
    expect(result.horizontal.pass).toBe(false);
    expect(result.vertical.pass).toBe(false);
    expect(result.seamless).toBe(false);
    report['seam-broken.png'] = { size: [image.width, image.height], ...result };
    writeEvidence('seam-report.json', `${JSON.stringify(report, null, 2)}\n`, 'lumina-m5-composer');
  });

  it('a broken vertical wrap fails only the vertical axis; an aggregate could not hide it', () => {
    const image = readPng(path.join(tilesDir, 'seamless-wrap.png'));
    // Add a top-to-bottom ramp: rows still wrap left to right, but the top and bottom rows now disagree.
    for (let y = 0; y < image.height; y += 1) {
      for (let x = 0; x < image.width; x += 1) {
        const i = (y * image.width + x) * 4;
        for (let c = 0; c < 3; c += 1) image.data[i + c] = image.data[i + c]! + Math.round((40 * y) / (image.height - 1));
      }
    }
    const result = measureSeams(image);
    expect(result.horizontal.pass).toBe(true);
    expect(result.vertical.pass).toBe(false);
    expect(result.seamless).toBe(false);
    const aggregate = (result.horizontal.seam + result.vertical.seam) / (result.horizontal.base + result.vertical.base);
    expect(result.vertical.ratio).toBeGreaterThan(aggregate);
  });

  it('measures the committed tile-cobble.png as documented (about 0.886 horizontal and 0.746 vertical)', () => {
    const image = readPng(path.join(demoDir, 'tile-cobble.png'));
    expect([image.width, image.height]).toEqual([1024, 1024]);
    const result = measureSeams(image);
    expect(result.horizontal.ratio).toBeCloseTo(0.886, 2);
    expect(result.vertical.ratio).toBeCloseTo(0.746, 2);
    expect(result.seamless).toBe(true);
  });

  it('a flat image has ratio 0, and a seam over a flat interior is Infinity', () => {
    expect(seamRatio(0, 0)).toBe(0);
    expect(seamRatio(3, 0)).toBe(Infinity);
    const flat: RgbaImage = { width: 4, height: 3, data: new Uint8ClampedArray(4 * 3 * 4).fill(200) };
    expect(measureSeams(flat)).toMatchObject({ horizontal: { ratio: 0, pass: true }, vertical: { ratio: 0, pass: true }, seamless: true });
    const tooSmall: RgbaImage = { width: 1, height: 3, data: new Uint8ClampedArray(12) };
    expect(() => measureSeams(tooSmall)).toThrow(RangeError);
  });
});

describe('pair seam ratio (tile A beside tile B)', () => {
  function tile(size: number, f: (x: number, y: number) => number): RgbaImage {
    const data = new Uint8ClampedArray(size * size * 4);
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        const v = f(x, y);
        data.set([v, v, v, 255], (y * size + x) * 4);
      }
    }
    return { width: size, height: size, data };
  }

  it('uses k = max(2, T/4) columns of each tile for the base and the touching columns for the seam', () => {
    // A: value 10x in every column, B continues the same ramp, so the seam equals every interior step.
    const a = tile(16, (x) => 10 + 2 * x);
    const b = tile(16, (x) => 10 + 2 * (x + 16));
    const h = pairSeamRatio(a, b, 'horizontal');
    expect(h.seam).toBe(2);
    expect(h.base).toBe(2);
    expect(h.ratio).toBe(1);
    expect(h.k).toBe(4);
    // A jump of 30 at the seam with steps of 2 inside.
    const c = tile(16, (x) => 100 + 2 * x);
    const jump = pairSeamRatio(a, c, 'horizontal');
    expect(jump.seam).toBe(Math.abs(10 + 30 - 100));
    expect(jump.ratio).toBeCloseTo(60 / 2, 9);
    expect(jump.pass).toBe(false);
    // Columns outside the last/first k (here k = 4) do not change the base.
    const noisyFar = tile(16, (x, y) => (x < 12 ? ((x * 7 + y * 13) % 50) + 100 : 10 + 2 * x));
    expect(pairSeamRatio(noisyFar, b, 'horizontal').base).toBe(2);
  });

  it('vertical pairs compare the bottom row of A with the top row of B', () => {
    const a = tile(8, (_x, y) => 50 + 3 * y);
    const b = tile(8, (_x, y) => 50 + 3 * (y + 8));
    const v = pairSeamRatio(a, b, 'vertical');
    expect(v).toMatchObject({ seam: 3, base: 3, ratio: 1, k: 2, pass: true });
    expect(pairSeamRatio(a, b, 'horizontal').base).toBe(0);
  });

  it('rejects tiles of different sizes', () => {
    expect(() => pairSeamRatio(tile(8, () => 1), tile(16, () => 1), 'horizontal')).toThrow(RangeError);
  });
});
