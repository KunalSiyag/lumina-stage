import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PNG } from 'pngjs';
import { describe, expect, it } from 'vitest';
import { rgbaHash } from '../../../../src/shared/image/hash';
import type { RgbaImage } from '../../../../src/shared/image/rgba';
import { CELL_MULTIPLE, DEFAULT_ALIGN_SETTINGS, alignClips, alignFrames, roundUpToMultiple } from '../../../../src/shared/pipeline/align';
import { alphaBounds } from '../../../../src/shared/pipeline/alpha';
import { sliceFrames } from '../../../../src/shared/pipeline/slice';
import { blank, fillRect, getPixel, readPng } from '../../../fixtures/synthetic';

const INK = [40, 140, 200, 255] as const;

/** An 80-pixel-high figure (head, torso, legs; 30 wide) with its top-left corner at (ox, oy). */
function figure80(ox: number, oy: number, width = 120, height = 150): RgbaImage {
  const image = blank(width, height);
  fillRect(image, ox + 5, oy, 20, 20, INK);
  fillRect(image, ox, oy + 20, 30, 40, INK);
  fillRect(image, ox + 3, oy + 60, 24, 20, INK);
  return image;
}

/** Measures through a PNG round trip with pngjs and a plain scan, not with the pipeline's own helpers. */
function measure(image: RgbaImage): { top: number; foot: number; left: number; right: number; height: number } {
  const png = PNG.sync.read(PNG.sync.write(Object.assign(new PNG({ width: image.width, height: image.height }), { data: Buffer.from(image.data) })));
  let top = Infinity;
  let foot = -1;
  let left = Infinity;
  let right = -1;
  for (let y = 0; y < png.height; y += 1) {
    for (let x = 0; x < png.width; x += 1) {
      if (png.data[(y * png.width + x) * 4 + 3]! < 16) continue;
      top = Math.min(top, y);
      foot = Math.max(foot, y);
      left = Math.min(left, x);
      right = Math.max(right, x);
    }
  }
  return { top, foot, left, right, height: foot - top + 1 };
}

function contactSheet(frames: RgbaImage[], name: string, guideRow?: number): string {
  const gap = 4;
  const width = frames.reduce((sum, f) => sum + f.width + gap, gap);
  const height = Math.max(...frames.map((f) => f.height)) + 2 * gap;
  const sheet = new PNG({ width, height });
  for (let i = 0; i < width * height; i += 1) sheet.data.set([245, 245, 245, 255], i * 4);
  let x0 = gap;
  for (const f of frames) {
    for (let y = 0; y < f.height; y += 1) {
      for (let x = 0; x < f.width; x += 1) {
        const a = f.data[(y * f.width + x) * 4 + 3]! / 255;
        const o = ((y + gap) * width + x0 + x) * 4;
        for (let c = 0; c < 3; c += 1) sheet.data[o + c] = Math.round(f.data[(y * f.width + x) * 4 + c]! * a + sheet.data[o + c]! * (1 - a));
      }
    }
    if (guideRow !== undefined) for (let x = 0; x < f.width; x += 1) sheet.data.set([230, 40, 40, 255], ((guideRow + gap) * width + x0 + x) * 4);
    x0 += f.width + gap;
  }
  const dir = path.join(os.tmpdir(), 'lumina-m2-slicing');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  fs.writeFileSync(file, PNG.sync.write(sheet));
  return file;
}

describe('VAL-SPRITE-007: four 80 px grounded frames against a 100 px anchor', () => {
  const offsets: Array<[number, number]> = [[10, 5], [50, 30], [25, 60], [70, 12]];
  const frames = offsets.map(([x, y]) => figure80(x, y));
  const anchor = blank(200, 200);
  fillRect(anchor, 70, 40, 60, 100, INK);
  const anchorHeight = alphaBounds(anchor)!.h;

  it('gives one cell size, one pivot, visible height 100 +/- 1 and zero foot-y spread', () => {
    expect(anchorHeight).toBe(100);
    const result = alignFrames(frames, { anchorHeight });
    expect(result.scale).toBeCloseTo(1.25, 10);
    expect(result.referenceHeight).toBe(80);
    expect(result.cell).toEqual({ w: 48, h: 112 });
    expect(result.pivot).toEqual({ x: 0.5, y: 1 });
    expect(result.pivotPx).toEqual({ x: 24, y: 112 });

    const rows = result.frames.map((f, i) => {
      const m = measure(f.image);
      const source = measure(frames[i]!);
      return { i, sourceHeight: source.height, outHeight: m.height, foot: m.foot, centreX: (m.left + m.right + 1) / 2, dims: [f.image.width, f.image.height] };
    });
    console.log('VAL-SPRITE-007 per-frame measurements (source/out heights, foot y, centre x, cell):');
    console.table(rows);
    const feet = rows.map((r) => r.foot);
    console.log('foot y values', feet, 'variance max-min =', Math.max(...feet) - Math.min(...feet));
    for (const row of rows) {
      expect(row.sourceHeight).toBe(80);
      expect(Math.abs(row.outHeight - 100)).toBeLessThanOrEqual(1);
      expect(row.dims).toEqual([48, 112]);
      expect(row.centreX).toBe(rows[0]!.centreX);
    }
    expect(Math.max(...feet) - Math.min(...feet)).toBe(0);
    expect(feet[0]).toBe(111);
    expect(rows[0]!.centreX).toBe(24);

    // Aspect ratio is untouched: 30 x 80 in, 38 x 100 out.
    const m = measure(result.frames[0]!.image);
    expect(Math.abs((m.right - m.left + 1) / m.height - 30 / 80)).toBeLessThan(0.01);

    const sources = contactSheet(frames, 'align-sources.png');
    const aligned = contactSheet(result.frames.map((f) => f.image), 'align-aligned-contact-sheet.png', 111);
    expect(fs.statSync(sources).size).toBeGreaterThan(0);
    expect(fs.statSync(aligned).size).toBeGreaterThan(0);
    console.log('contact sheets:', sources, aligned);
  });

  it('reports each frame: source and output heights, foot row and bounds', () => {
    const result = alignFrames(frames, { anchorHeight });
    for (const f of result.frames) {
      expect(f.empty).toBe(false);
      expect(f.sourceHeight).toBe(80);
      expect(f.outputHeight).toBe(100);
      expect(f.footY).toBe(111);
      expect(f.outputBounds).toEqual({ x: 5, y: 12, w: 38, h: 100 });
    }
  });

  it('is deterministic and leaves the inputs untouched', async () => {
    const before = await Promise.all(frames.map((f) => rgbaHash(f)));
    const a = alignFrames(frames, { anchorHeight });
    const b = alignFrames(frames, { anchorHeight });
    expect(await Promise.all(a.frames.map((f) => rgbaHash(f.image)))).toEqual(await Promise.all(b.frames.map((f) => rgbaHash(f.image))));
    expect(await Promise.all(frames.map((f) => rgbaHash(f)))).toEqual(before);
  });
});

describe('cell size and placement', () => {
  const frames = [figure80(10, 5), figure80(50, 30)];

  it('rounds both cell dimensions up to a multiple of 16', () => {
    expect(CELL_MULTIPLE).toBe(16);
    expect(roundUpToMultiple(1)).toBe(16);
    expect(roundUpToMultiple(16)).toBe(16);
    expect(roundUpToMultiple(17)).toBe(32);
    for (const anchorHeight of [64, 97, 100, 131, 205]) {
      const { cell } = alignFrames(frames, { anchorHeight });
      expect(cell.w % 16).toBe(0);
      expect(cell.h % 16).toBe(0);
      expect(cell.h).toBeGreaterThanOrEqual(anchorHeight);
      expect(cell.h).toBeLessThan(anchorHeight + 16);
    }
  });

  it('puts the feet on the bottom row by default and above it by baselineOffset; padding keeps the top clear', () => {
    const plain = alignFrames(frames, { anchorHeight: 100 });
    expect(plain.baselineY).toBe(111);
    const lifted = alignFrames(frames, { anchorHeight: 100, settings: { padding: 6, baselineOffset: 10 } });
    expect(lifted.cell.h).toBe(128);
    expect(lifted.baselineY).toBe(117);
    for (const f of lifted.frames) {
      const m = measure(f.image);
      expect(m.foot).toBe(117);
      expect(m.top).toBeGreaterThanOrEqual(6);
      expect(m.left).toBeGreaterThanOrEqual(6);
      expect(f.image.width - 1 - m.right).toBeGreaterThanOrEqual(6);
    }
  });

  it('rejects a negative baselineOffset', () => {
    expect(() => alignFrames(frames, { anchorHeight: 100, settings: { baselineOffset: -1 } })).toThrow(RangeError);
  });

  it('uses a provided shared cell verbatim and grows it only when the content does not fit', () => {
    const roomy = alignFrames(frames, { anchorHeight: 100, cell: { w: 256, h: 256 } });
    expect(roomy.cell).toEqual({ w: 256, h: 256 });
    expect(roomy.grewCell).toBe(false);
    expect(roomy.baselineY).toBe(255);
    expect(roomy.pivotPx).toEqual({ x: 128, y: 256 });
    const tight = alignFrames(frames, { anchorHeight: 100, cell: { w: 16, h: 16 } });
    expect(tight.grewCell).toBe(true);
    expect(tight.cell).toEqual({ w: 48, h: 112 });
  });

  it('clips of one project share the union cell and each keeps its own strip-wide scale', () => {
    const tall = [figure80(10, 5), figure80(30, 20)];
    const wide: RgbaImage[] = [0, 1].map((i) => {
      const image = blank(200, 120);
      fillRect(image, 10 + i * 5, 30, 90, 60, INK);
      return image;
    });
    const [a, b] = alignClips([tall, wide], { anchorHeight: 100 });
    expect(a!.scale).toBeCloseTo(1.25, 10);
    expect(b!.scale).toBeCloseTo(100 / 60, 10);
    expect(a!.cell).toEqual(b!.cell);
    expect(a!.cell).toEqual({ w: 160, h: 112 });
    for (const result of [a!, b!]) for (const f of result.frames) expect([f.image.width, f.image.height]).toEqual([160, 112]);
    expect(measure(a!.frames[0]!.image).foot).toBe(measure(b!.frames[0]!.image).foot);
  });
});

describe('strip-wide scale', () => {
  const heights = [78, 80, 80, 82];
  const frames = heights.map((h, i) => {
    const image = blank(100, 120);
    fillRect(image, 20 + i * 5, 10, 30, h, INK);
    return image;
  });

  it('median reference scales every frame by the same factor, never frame by frame', () => {
    const result = alignFrames(frames, { anchorHeight: 100 });
    expect(result.referenceHeight).toBe(80);
    expect(result.scale).toBeCloseTo(1.25, 10);
    expect(result.frames.map((f) => f.outputHeight)).toEqual([98, 100, 100, 103]);
    expect(result.frames.map((f) => measure(f.image).foot)).toEqual([result.baselineY, result.baselineY, result.baselineY, result.baselineY]);
  });

  it('max reference and none reference', () => {
    const max = alignFrames(frames, { anchorHeight: 100, settings: { scaleReference: 'max' } });
    expect(max.referenceHeight).toBe(82);
    expect(max.scale).toBeCloseTo(100 / 82, 10);
    const none = alignFrames(frames, { anchorHeight: 100, settings: { scaleReference: 'none' } });
    expect(none.scale).toBe(1);
    expect(none.frames.map((f) => f.outputHeight)).toEqual(heights);
  });

  it('with scale 1 the pixels are copied untouched, partial alpha included', () => {
    const image = blank(40, 60);
    for (let y = 0; y < 50; y += 1) for (let x = 0; x < 20; x += 1) image.data.set([(x * 13) % 256, (y * 5) % 256, 77, 16 + ((x * 7 + y * 3) % 240)], ((y + 5) * 40 + x + 10) * 4);
    const out = alignFrames([image], { anchorHeight: 50, settings: { scaleReference: 'none' } });
    const cell = out.frames[0]!.image;
    const left = Math.round(cell.width / 2 - 10);
    const top = out.baselineY - 49;
    for (let y = 0; y < 50; y += 1) {
      for (let x = 0; x < 20; x += 1) {
        expect(getPixel(cell, left + x, top + y)).toEqual(getPixel(image, 10 + x, 5 + y));
      }
    }
  });

  it('needs a positive anchor height unless the scale is switched off', () => {
    expect(() => alignFrames(frames, { anchorHeight: 0 })).toThrow(RangeError);
    expect(() => alignFrames(frames, { anchorHeight: 0, settings: { scaleReference: 'none' } })).not.toThrow();
  });
});

describe('resampling quality', () => {
  it('keeps edge colours pure: no dark or tinted fringe on a soft-edged sprite', () => {
    const image = blank(80, 100);
    fillRect(image, 20, 10, 40, 80, [255, 0, 0, 255]);
    fillRect(image, 19, 10, 1, 80, [255, 0, 0, 128]);
    fillRect(image, 60, 10, 1, 80, [255, 0, 0, 128]);
    // A transparent notch inside the bounds, with a green colour hidden under alpha 0.
    fillRect(image, 30, 40, 11, 11, [0, 255, 0, 0]);
    const out = alignFrames([image], { anchorHeight: 130 }).frames[0]!.image;
    let soft = 0;
    for (let i = 0; i < out.width * out.height; i += 1) {
      const a = out.data[i * 4 + 3]!;
      if (a === 0) continue;
      if (a < 255) soft += 1;
      expect([out.data[i * 4], out.data[i * 4 + 1], out.data[i * 4 + 2]]).toEqual([255, 0, 0]);
    }
    expect(soft).toBeGreaterThan(0);
  });
});

describe('horizontal modes', () => {
  /** A 20-wide body with a thin 40-wide spear on its right: the box centre and the alpha centroid differ a lot. */
  const spear = (): RgbaImage => {
    const image = blank(120, 100);
    fillRect(image, 10, 20, 20, 60, INK);
    fillRect(image, 30, 30, 40, 2, INK);
    return image;
  };

  it('box-center puts the box centre on the cell centre', () => {
    const out = alignFrames([spear()], { anchorHeight: 60, settings: { scaleReference: 'none' } });
    const m = measure(out.frames[0]!.image);
    expect(Math.abs((m.left + m.right + 1) / 2 - out.cell.w / 2)).toBeLessThanOrEqual(0.5);
  });

  it('alpha-centroid puts the alpha centroid on the cell centre and widens the cell for the spear', () => {
    const boxMode = alignFrames([spear()], { anchorHeight: 60, settings: { scaleReference: 'none' } });
    const out = alignFrames([spear()], { anchorHeight: 60, settings: { scaleReference: 'none', horizontal: 'alpha-centroid' } });
    const cell = out.frames[0]!.image;
    let weight = 0;
    let moment = 0;
    for (let y = 0; y < cell.height; y += 1) {
      for (let x = 0; x < cell.width; x += 1) {
        const a = cell.data[(y * cell.width + x) * 4 + 3]!;
        if (a < 16) continue;
        weight += a;
        moment += a * (x + 0.5);
      }
    }
    expect(Math.abs(moment / weight - out.cell.w / 2)).toBeLessThanOrEqual(0.6);
    expect(out.cell.w).toBeGreaterThan(boxMode.cell.w);
    const m = measure(cell);
    expect(m.left).toBeGreaterThanOrEqual(0);
    expect(m.right).toBeLessThanOrEqual(cell.width - 1);
  });

  it('defaults are median, box-center, padding 0, baseline offset 0', () => {
    expect(DEFAULT_ALIGN_SETTINGS).toEqual({ horizontal: 'box-center', scaleReference: 'median', padding: 0, baselineOffset: 0 });
  });
});

describe('empty frames', () => {
  it('flags an empty frame, leaves it transparent and keeps it out of the scale', () => {
    const frames = [figure80(10, 5), blank(120, 150), figure80(40, 30)];
    const result = alignFrames(frames, { anchorHeight: 100 });
    expect(result.frames.map((f) => f.empty)).toEqual([false, true, false]);
    expect(result.referenceHeight).toBe(80);
    const empty = result.frames[1]!;
    expect([empty.image.width, empty.image.height]).toEqual([48, 112]);
    expect(empty.image.data.every((v) => v === 0)).toBe(true);
    expect(empty.footY).toBe(-1);
    expect(empty.outputBounds).toBeNull();
  });

  it('throws when nothing visible is left to align', () => {
    expect(() => alignFrames([blank(10, 10), blank(10, 10)], { anchorHeight: 50 })).toThrow(/visible/i);
    expect(() => alignFrames([], { anchorHeight: 50 })).toThrow();
  });
});

describe('real demo clips', () => {
  it('aligns the walk strip to the fox anchor: one cell, one foot row, scale from the median height', () => {
    const demo = (name: string) => readPng(path.resolve(__dirname, '../../../../public/demo', name));
    const anchorHeight = alphaBounds(demo('fox-anchor.png'))!.h;
    expect(anchorHeight).toBe(751);
    const { frames: cut } = sliceFrames(demo('fox-strip-walk.png'), { requested: 4 });
    const result = alignFrames(cut, { anchorHeight });
    expect(result.referenceHeight).toBe(636);
    expect(result.scale).toBeCloseTo(751 / 636, 10);
    expect(result.cell.w % 16).toBe(0);
    expect(result.cell.h % 16).toBe(0);
    const feet = result.frames.map((f) => measure(f.image).foot);
    expect(Math.max(...feet) - Math.min(...feet)).toBe(0);
    expect(feet[0]).toBe(result.cell.h - 1);
    for (const f of result.frames) {
      expect(f.image.width).toBe(result.cell.w);
      expect(Math.abs(f.outputHeight - (f.sourceHeight * 751) / 636)).toBeLessThanOrEqual(1);
    }
    contactSheet(result.frames.map((f) => f.image), 'align-fox-walk-contact-sheet.png', result.baselineY);
  });
});
