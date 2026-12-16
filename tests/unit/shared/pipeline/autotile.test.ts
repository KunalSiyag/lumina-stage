import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { BLOB_MASKS, CORNER_MASKS, type TilesetLayout } from '../../../../src/shared/export/tileset-manifest';
import { encodePng } from '../../../../src/shared/export/png';
import { cropImage, type RgbaImage } from '../../../../src/shared/image/rgba';
import {
  blobCoverageAt,
  boxDownsample,
  canonicalPairs,
  composeTileset,
  cornerCoverageAt,
  deriveBaseTerrain,
  NEIGHBOUR_WEIGHTS,
} from '../../../../src/shared/pipeline/autotile';
import { measureSeams, pairSeamRatio, SEAM_RATIO_LIMIT } from '../../../../src/shared/pipeline/seam';
import { handleRequest } from '../../../../src/shared/pipeline/workers/handlers';
import { writeEvidence } from '../../../fixtures/evidence';
import { blank, fillRect, readPng } from '../../../fixtures/synthetic';

const { N, NE, E, SE, S, SW, W, NW } = NEIGHBOUR_WEIGHTS;
const demoDir = path.resolve(__dirname, '../../../../public/demo');
const COBBLE = readPng(path.join(demoDir, 'tile-cobble.png'));
const T = 32;

// ---- independent oracles (share no code with the composer) ----

const on = (mask: number, weight: number) => (mask & weight) !== 0;

/** All 256 masks filtered by the blob rule itself, so BLOB_MASKS is verified transitively. */
function oracleBlobMasks(): number[] {
  const out: number[] = [];
  for (let mask = 0; mask < 256; mask += 1) {
    const cornerNeeds = (corner: number, first: number, second: number) =>
      (mask & corner) === 0 || (on(mask, first) && on(mask, second));
    if (cornerNeeds(NE, N, E) && cornerNeeds(SE, E, S) && cornerNeeds(SW, S, W) && cornerNeeds(NW, W, N)) out.push(mask);
  }
  return out;
}

function oracleCornerMasks(): number[] {
  const out: number[] = [];
  for (let mask = 0; mask < 256; mask += 1) if ((mask & ~(NE | SE | SW | NW)) === 0) out.push(mask);
  return out.sort((a, b) => a - b);
}

function oracleCornerPairs(axis: 'horizontal' | 'vertical'): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const a of oracleCornerMasks()) {
    for (const b of oracleCornerMasks()) {
      const ok = axis === 'horizontal'
        ? on(a, NE) === on(b, NW) && on(a, SE) === on(b, SW)
        : on(a, SW) === on(b, NW) && on(a, SE) === on(b, NE);
      if (ok) out.push([a, b]);
    }
  }
  return out;
}

function oracleBlobPairs(axis: 'horizontal' | 'vertical'): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const a of oracleBlobMasks()) {
    for (const b of oracleBlobMasks()) {
      if (axis === 'horizontal') {
        if (!on(a, E) || !on(b, W)) continue;
        if (on(a, NE) !== (on(a, N) && on(b, N)) || on(b, NW) !== (on(a, N) && on(b, N))) continue;
        if (on(a, SE) !== (on(a, S) && on(b, S)) || on(b, SW) !== (on(a, S) && on(b, S))) continue;
      } else {
        if (!on(a, S) || !on(b, N)) continue;
        if (on(a, SE) !== (on(a, E) && on(b, E)) || on(b, NE) !== (on(a, E) && on(b, E))) continue;
        if (on(a, SW) !== (on(a, W) && on(b, W)) || on(b, NW) !== (on(a, W) && on(b, W))) continue;
      }
      out.push([a, b]);
    }
  }
  return out;
}

/** Plain box-average loops with the language's clamped rounding, written independently of the composer. */
function oracleDownsample(image: RgbaImage, size: number): RgbaImage {
  const fx = image.width / size;
  const fy = image.height / size;
  const out = blank(size, size);
  const round = new Uint8ClampedArray(3);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      for (let dy = 0; dy < fy; dy += 1) {
        for (let dx = 0; dx < fx; dx += 1) {
          const i = ((y * fy + dy) * image.width + x * fx + dx) * 4;
          r += image.data[i]!;
          g += image.data[i + 1]!;
          b += image.data[i + 2]!;
        }
      }
      const n = fx * fy;
      round[0] = r / n;
      round[1] = g / n;
      round[2] = b / n;
      out.data.set([round[0]!, round[1]!, round[2]!, 255], (y * size + x) * 4);
    }
  }
  return out;
}

function oracleBase(f: RgbaImage): { image: RgbaImage; mean: [number, number, number] } {
  const n = f.width * f.height;
  const mean: [number, number, number] = [0, 0, 0];
  for (let i = 0; i < f.data.length; i += 4) {
    mean[0] += f.data[i]!;
    mean[1] += f.data[i + 1]!;
    mean[2] += f.data[i + 2]!;
  }
  mean[0] /= n;
  mean[1] /= n;
  mean[2] /= n;
  return { image: f, mean };
}

function cropByMask(composed: { sheet: RgbaImage; manifest: { tiles: Array<{ index: number; atlas: { x: number; y: number }; mask: number }> } }, mask: number): RgbaImage {
  const tile = composed.manifest.tiles.find((t) => t.mask === mask);
  if (!tile) throw new Error(`no tile with mask ${mask}`);
  return cropImage(composed.sheet, { x: tile.atlas.x * T, y: tile.atlas.y * T, w: T, h: T });
}

function composeFromCobble(layout: TilesetLayout) {
  return composeTileset(COBBLE, layout, { tileSize: T, image: `${layout}-32.png`, terrainName: `cobble-${layout}` });
}

// ---- the tests ----

describe('box downsample', () => {
  it('reduces the committed seamless fixture to one period with plain block means', () => {
    const source = readPng(path.resolve(__dirname, '../../../fixtures/tiles/seamless-wrap.png'));
    expect([source.width, source.height]).toEqual([128, 96]);
    const small = boxDownsample(source, 32);
    expect([small.width, small.height]).toEqual([32, 32]);
    const want = oracleDownsample(source, 32);
    expect(Buffer.from(small.data).equals(Buffer.from(want.data))).toBe(true);
  });

  it('is an exact copy when the size already matches', () => {
    const source = boxDownsample(readPng(path.resolve(__dirname, '../../../fixtures/tiles/seam-broken.png')), 32);
    const same = boxDownsample(source, 32);
    expect([same.width, same.height]).toEqual([32, 32]);
    expect(Buffer.from(same.data).equals(Buffer.from(source.data))).toBe(true);
  });

  it('rejects sizes that do not divide the material', () => {
    const source = { width: 100, height: 50, data: new Uint8ClampedArray(100 * 50 * 4) };
    expect(() => boxDownsample(source as RgbaImage, 32)).toThrow(RangeError);
    expect(() => boxDownsample(source as RgbaImage, 0)).toThrow(RangeError);
  });
});

describe('base terrain', () => {
  it('is 0.5 * (0.45 * F) + 0.5 * (0.35 * mean(F)) per channel', () => {
    const f = blank(2, 2);
    f.data.set([0, 0, 0, 255], 0);
    f.data.set([100, 50, 25, 255], 4);
    f.data.set([200, 100, 50, 255], 8);
    f.data.set([100, 50, 25, 255], 12);
    const base = deriveBaseTerrain(f);
    const mean = [100, 50, 25];
    for (let p = 0; p < 4; p += 1) {
      for (let c = 0; c < 3; c += 1) {
        const source = f.data[p * 4 + c]!;
        expect(Math.abs(base.data[p * 4 + c]! - (0.225 * source + 0.175 * mean[c]!))).toBeLessThanOrEqual(1);
      }
      expect(base.data[p * 4 + 3]).toBe(255);
    }
  });

  it('turns a flat material into exactly 40 percent of its colour', () => {
    const flat = blank(4, 4);
    fillRect(flat, 0, 0, 4, 4, [200, 100, 50, 255]);
    const base = deriveBaseTerrain(flat);
    for (let i = 0; i < base.data.length; i += 4) {
      expect([base.data[i], base.data[i + 1], base.data[i + 2], base.data[i + 3]]).toEqual([80, 40, 20, 255]);
    }
  });
});

describe('coverage geometry', () => {
  it('corner coverage is 0 for mask 0 and 1 for all four corners, everywhere', () => {
    for (let y = 0; y < T; y += 3) {
      for (let x = 0; x < T; x += 3) {
        expect(cornerCoverageAt(0, x, y, T)).toBe(0);
        expect(cornerCoverageAt(NE | SE | SW | NW, x, y, T)).toBe(1);
      }
    }
  });

  it('corner coverage ramps across the 0.5 iso-line between a set and an unset corner', () => {
    const mask = NE; // only the top-right vertex is material
    const values: number[] = [];
    for (let x = 27; x >= 5; x -= 1) values.push(cornerCoverageAt(mask, x, T - 1 - x, T));
    for (let i = 1; i < values.length; i += 1) expect(values[i]).toBeLessThanOrEqual(values[i - 1]!);
    expect(values[0]).toBe(1);
    expect(values[values.length - 1]!).toBe(0);
    // the antialiased band leaves strictly intermediate coverage on the iso-line
    expect(values.some((value) => value > 0 && value < 1)).toBe(true);
    // opposite corners (NW and SE set) balance to 0.5 at the tile centre, right on the iso-line
    expect(cornerCoverageAt(NW | SE, 15, 15, T)).toBeCloseTo(0.5, 1);
  });

  it('blob coverage is 1 for mask 255 and carves the documented shapes for mask 0', () => {
    for (let y = 0; y < T; y += 3) {
      for (let x = 0; x < T; x += 3) expect(blobCoverageAt(255, x, y, T)).toBe(1);
    }
    const d = T / 8;
    expect(blobCoverageAt(0, 15, 15, T)).toBe(1); // interior
    expect(blobCoverageAt(0, 1, 15, T)).toBeLessThan(1); // inside the straight left border
    expect(blobCoverageAt(0, 1, 15, T)).toBeGreaterThan(blobCoverageAt(0, 0, 15, T));
    expect(blobCoverageAt(0, Math.round(d) + 1, 15, T)).toBe(1); // past the d-thick border
  });

  it('an unset diagonal with both adjacent edges set carves a quarter-disc notch at the tile corner', () => {
    const mask = S | W; // SW diagonal outside, N and E cells outside too
    expect(blobCoverageAt(mask, 0, T - 1, T)).toBeLessThan(0.2); // deep in the notch
    expect(blobCoverageAt(mask, 2, T - 3, T)).toBeGreaterThan(0.9); // just outside the disc
    // away from the notch the border is straight: coverage recovers to 1 along the left edge
    expect(blobCoverageAt(mask, 0, 15, T)).toBe(1);
  });
});

describe('autotile composition from the seamless sample (VAL-TILES-002)', () => {
  const corner = composeFromCobble('corner');
  const blob = composeFromCobble('blob');
  const composed = { corner, blob };

  it('the canonical mask tables are exactly the 16 and 47 documented masks', () => {
    expect(oracleCornerMasks()).toEqual([...CORNER_MASKS]);
    expect(oracleBlobMasks()).toEqual([...BLOB_MASKS]);
    expect(oracleBlobMasks()).toHaveLength(47);
  });

  it.each(['corner', 'blob'] as const)('the %s sheet holds every canonical mask once, nonempty, in ascending row-major order', (layout) => {
    const set = composed[layout];
    const masks = layout === 'corner' ? CORNER_MASKS : BLOB_MASKS;
    const columns = layout === 'corner' ? 4 : 8;
    const rows = layout === 'corner' ? 4 : 6;
    expect(set.manifest.layout).toBe(layout);
    expect(set.manifest.tileSize).toBe(T);
    expect(set.manifest.image).toBe(`${layout}-32.png`);
    expect(set.manifest.terrain.name).toBe(`cobble-${layout}`);
    expect(set.manifest.tiles.map((tile) => tile.mask)).toEqual([...masks]);
    expect(new Set(set.manifest.tiles.map((tile) => tile.mask)).size).toBe(masks.length);
    expect([set.sheet.width, set.sheet.height]).toEqual([columns * T, rows * T]);
    set.manifest.tiles.forEach((tile, index) => {
      expect(tile.index).toBe(index);
      expect(tile.atlas).toEqual({ x: index % columns, y: Math.floor(index / columns) });
      const cell = cropImage(set.sheet, { x: tile.atlas.x * T, y: tile.atlas.y * T, w: T, h: T });
      for (let i = 3; i < cell.data.length; i += 4) expect(cell.data[i]).toBe(255);
    });
    if (layout === 'blob') {
      const empty = cropImage(set.sheet, { x: 7 * T, y: 5 * T, w: T, h: T });
      for (let i = 3; i < empty.data.length; i += 4) expect(empty.data[i]).toBe(0);
    }
  });

  it('the full-material tiles are the downsampled period exactly and mask 0 is the derived base', () => {
    const f = oracleDownsample(COBBLE, T);
    const { mean } = oracleBase(f);
    const fullCorner = cropByMask(corner, NE | SE | SW | NW);
    expect(Buffer.from(fullCorner.data).equals(Buffer.from(f.data))).toBe(true);
    const fullBlob = cropByMask(blob, 255);
    expect(Buffer.from(fullBlob.data).equals(Buffer.from(f.data))).toBe(true);
    const base = cropByMask(corner, 0);
    for (let p = 0; p < T * T; p += 1) {
      for (let c = 0; c < 3; c += 1) {
        const want = 0.225 * f.data[p * 4 + c]! + 0.175 * mean[c]!;
        expect(Math.abs(base.data[p * 4 + c]! - want)).toBeLessThanOrEqual(1);
      }
    }
  });

  it('a flat material composes exact integer tiles: pure base, pure material, and a masked blob', () => {
    const flat = blank(64, 64);
    fillRect(flat, 0, 0, 64, 64, [200, 100, 50, 255]);
    const flatCorner = composeTileset(flat, 'corner', { tileSize: 32, image: 'flat.png' });
    const zero = cropImage(flatCorner.sheet, { x: 0, y: 0, w: 32, h: 32 });
    const all = cropImage(flatCorner.sheet, { x: 3 * 32, y: 3 * 32, w: 32, h: 32 });
    for (let i = 0; i < zero.data.length; i += 4) {
      expect([zero.data[i], zero.data[i + 1], zero.data[i + 2], zero.data[i + 3]]).toEqual([80, 40, 20, 255]);
      expect([all.data[i], all.data[i + 1], all.data[i + 2], all.data[i + 3]]).toEqual([200, 100, 50, 255]);
    }
    const flatBlob = composeTileset(flat, 'blob', { tileSize: 32, image: 'flat.png' });
    const blobFull = cropByMask(flatBlob, 255);
    for (let i = 0; i < blobFull.data.length; i += 4) {
      expect([blobFull.data[i], blobFull.data[i + 1], blobFull.data[i + 2]]).toEqual([200, 100, 50]);
    }
    const blobEmpty = cropByMask(flatBlob, 0);
    const centre = (16 * 32 + 16) * 4;
    expect([blobEmpty.data[centre], blobEmpty.data[centre + 1], blobEmpty.data[centre + 2]]).toEqual([200, 100, 50]);
    const cornerPx = (0 * 32 + 0) * 4;
    const nearBase = Math.abs(blobEmpty.data[cornerPx]! - 80) + Math.abs(blobEmpty.data[cornerPx + 1]! - 40) + Math.abs(blobEmpty.data[cornerPx + 2]! - 20);
    const nearMaterial = Math.abs(blobEmpty.data[cornerPx]! - 200) + Math.abs(blobEmpty.data[cornerPx + 1]! - 100) + Math.abs(blobEmpty.data[cornerPx + 2]! - 50);
    expect(nearBase).toBeLessThan(nearMaterial);
  });

  it('every canonical compatible pair of both layouts and both axes scores at most 1.3', () => {
    const report: Record<string, unknown> = {};
    for (const layout of ['corner', 'blob'] as const) {
      const set = composed[layout];
      const byMask = new Map(set.manifest.tiles.map((tile) => [tile.mask, cropImage(set.sheet, { x: tile.atlas.x * T, y: tile.atlas.y * T, w: T, h: T })]));
      for (const axis of ['horizontal', 'vertical'] as const) {
        const oracle = layout === 'corner' ? oracleCornerPairs(axis) : oracleBlobPairs(axis);
        expect(oracle.length, `${layout} ${axis} canonical pairs`).toBeGreaterThan(0);
        if (layout === 'corner') expect(oracle).toHaveLength(64);
        expect(canonicalPairs(layout, axis)).toEqual(oracle);
        let worstRatio = 0;
        let worstPair: [number, number] | null = null;
        for (const [a, b] of oracle) {
          const result = pairSeamRatio(byMask.get(a)!, byMask.get(b)!, axis);
          if (result.ratio > worstRatio) {
            worstRatio = result.ratio;
            worstPair = [a, b];
          }
        }
        expect(worstRatio, `${layout} ${axis} worst pair ${JSON.stringify(worstPair)}`).toBeLessThanOrEqual(SEAM_RATIO_LIMIT);
        report[`${layout}-${axis}`] = { pairs: oracle.length, worstRatio, worstPair };
      }
      report[`${layout}-sheet`] = `${layout}-32.png`;
      writeEvidence(`${layout}-32.png`, encodePng(set.sheet), 'lumina-m5-composer');
    }
    report['material-seam'] = measureSeams(COBBLE);
    writeEvidence('autotile-pairs-report.json', `${JSON.stringify(report, null, 2)}\n`, 'lumina-m5-composer');
  });
});

describe('tile worker operations', () => {
  it('seamCheck answers with the same report as the direct call', async () => {
    const { response } = await handleRequest({ id: 1, op: 'seamCheck', payload: { image: COBBLE } });
    expect(response.ok).toBe(true);
    if (!response.ok) return;
    expect(response.result).toEqual(measureSeams(COBBLE));
  });

  it('composeTiles returns the sheet and manifest and transfers the sheet buffer', async () => {
    const { response, transfer } = await handleRequest({
      id: 2,
      op: 'composeTiles',
      payload: { material: COBBLE, layout: 'corner', options: { tileSize: T, image: 'worker.png' } },
    });
    expect(response.ok).toBe(true);
    if (!response.ok) return;
    const result = response.result as { sheet: RgbaImage; manifest: { layout: TilesetLayout; tiles: unknown[] } };
    expect([result.sheet.width, result.sheet.height]).toEqual([4 * T, 4 * T]);
    expect(result.manifest.layout).toBe('corner');
    expect(result.manifest.tiles).toHaveLength(16);
    expect(transfer).toEqual([result.sheet.data.buffer]);
  });
});
