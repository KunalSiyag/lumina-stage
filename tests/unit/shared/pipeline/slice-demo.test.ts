import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Box } from '../../../../src/shared/image/rgba';
import { sliceFrames, sliceStrip } from '../../../../src/shared/pipeline/slice';
import { floodLabels, readPng } from '../../../fixtures/synthetic';

const demo = (name: string) => readPng(path.resolve(__dirname, '../../../../public/demo', name));

/*
 * The expected boxes come from a separate stack flood fill over the committed PNGs (read with pngjs),
 * and the first test re-derives them in the test itself, so they do not depend on the slicer.
 */
const IDLE: Box[] = [
  { x: 59, y: 15, w: 426, h: 657 },
  { x: 557, y: 15, w: 421, h: 653 },
  { x: 1056, y: 15, w: 415, h: 653 },
  { x: 1548, y: 19, w: 418, h: 652 },
];
const WALK: Box[] = [
  { x: 91, y: 18, w: 395, h: 636 },
  { x: 575, y: 18, w: 364, h: 636 },
  { x: 1054, y: 20, w: 382, h: 634 },
  { x: 1540, y: 18, w: 359, h: 636 },
];
const TURNAROUND: Box[] = [
  { x: 16, y: 74, w: 270, h: 533 },
  { x: 286, y: 70, w: 276, h: 538 },
  { x: 556, y: 68, w: 227, h: 540 },
  { x: 809, y: 70, w: 217, h: 537 },
  { x: 1077, y: 70, w: 211, h: 538 },
  { x: 1332, y: 69, w: 215, h: 539 },
  { x: 1579, y: 68, w: 218, h: 540 },
  { x: 1804, y: 72, w: 230, h: 536 },
];

function oracleBoxes(name: string): { figures: Box[]; specks: number } {
  const image = demo(name);
  const { labels, count } = floodLabels(image);
  const boxes = Array.from({ length: count }, () => ({ x0: Infinity, y0: Infinity, x1: -1, y1: -1, area: 0 }));
  for (let i = 0; i < labels.length; i += 1) {
    const id = labels[i]!;
    if (id === 0) continue;
    const b = boxes[id - 1]!;
    const x = i % image.width;
    const y = (i - x) / image.width;
    b.x0 = Math.min(b.x0, x);
    b.x1 = Math.max(b.x1, x);
    b.y0 = Math.min(b.y0, y);
    b.y1 = Math.max(b.y1, y);
    b.area += 1;
  }
  const big = boxes.filter((b) => b.area > 1000);
  return {
    figures: big.map((b) => ({ x: b.x0, y: b.y0, w: b.x1 - b.x0 + 1, h: b.y1 - b.y0 + 1 })).sort((a, b) => a.x - b.x),
    specks: boxes.length - big.length,
  };
}

describe('real demo sheets (4 / 4 / 8 figures, specks, overlapping bounds)', () => {
  it('the hand-written expectations agree with a separate flood-fill oracle', () => {
    expect(oracleBoxes('fox-strip-idle.png')).toEqual({ figures: IDLE, specks: 4 });
    expect(oracleBoxes('fox-strip-walk.png')).toEqual({ figures: WALK, specks: 3 });
    expect(oracleBoxes('fox-turnaround.png')).toEqual({ figures: TURNAROUND, specks: 8 });
  });

  it('fox-strip-idle slices into 4 boxes and drops its 4 specks', () => {
    const result = sliceStrip(demo('fox-strip-idle.png'), { requested: 4 });
    expect(result.boxes).toEqual(IDLE);
    expect(result).toMatchObject({ found: 4, status: 'match', rows: 1, specksDropped: 4, strays: 0, partsMerged: 0 });
  });

  it('fox-strip-walk slices into 4 boxes and drops its 3 specks', () => {
    const result = sliceStrip(demo('fox-strip-walk.png'), { requested: 4 });
    expect(result.boxes).toEqual(WALK);
    expect(result).toMatchObject({ found: 4, status: 'match', rows: 1, specksDropped: 3 });
  });

  it('fox-turnaround slices into 8 boxes, in sheet order, although three bounding boxes overlap', () => {
    const result = sliceStrip(demo('fox-turnaround.png'), { requested: 8 });
    expect(result.boxes).toEqual(TURNAROUND);
    expect(result).toMatchObject({ found: 8, status: 'match', rows: 1, specksDropped: 8, strays: 0 });
    const [, second, third] = result.boxes as [Box, Box, Box, ...Box[]];
    expect(third.x).toBeLessThan(second.x + second.w); // views 2 and 3 really do overlap
  });

  it('asking the idle strip for 6 frames reports the mismatch and keeps the 4 real boxes', () => {
    const result = sliceStrip(demo('fox-strip-idle.png'), { requested: 6 });
    expect(result.boxes).toEqual(IDLE);
    expect(result.status).toBe('mismatch');
    expect(result.message).toBe('requested 6, found 4');
  });

  it('turnaround frames hold only their own figure: neighbour pixels in the overlap are cleared', () => {
    const image = demo('fox-turnaround.png');
    const { labels } = floodLabels(image);
    const { result, frames } = sliceFrames(image, { requested: 8 });
    expect(frames).toHaveLength(8);
    result.boxes.forEach((box, f) => {
      const frame = frames[f]!;
      expect([frame.width, frame.height]).toEqual([box.w, box.h]);
      // The oracle id of this figure is the flood-fill label under the box's centre-most opaque pixel.
      const owners = new Map<number, number>();
      for (let y = 0; y < box.h; y += 1) {
        for (let x = 0; x < box.w; x += 1) {
          const id = labels[(box.y + y) * image.width + box.x + x]!;
          if (id > 0) owners.set(id, (owners.get(id) ?? 0) + 1);
        }
      }
      const own = [...owners.entries()].sort((a, b) => b[1] - a[1])[0]![0];
      let wrong = 0;
      for (let y = 0; y < box.h; y += 1) {
        for (let x = 0; x < box.w; x += 1) {
          const id = labels[(box.y + y) * image.width + box.x + x]!;
          const kept = frame.data[(y * box.w + x) * 4 + 3]! >= 16;
          if (kept !== (id === own)) wrong += 1;
        }
      }
      expect(wrong).toBe(0);
    });
    const [, b1, b2] = result.boxes as [Box, Box, Box, ...Box[]];
    expect(b2.x < b1.x + b1.w).toBe(true);
  });

  it('frames keep the native pixels of their own figure, partial alpha included', () => {
    const image = demo('fox-strip-walk.png');
    const { result, frames } = sliceFrames(image, { requested: 4 });
    const box = result.boxes[1]!;
    const frame = frames[1]!;
    let partial = 0;
    let changed = 0;
    for (let y = 0; y < box.h; y += 1) {
      for (let x = 0; x < box.w; x += 1) {
        const s = ((box.y + y) * image.width + box.x + x) * 4;
        const d = (y * box.w + x) * 4;
        if (frame.data[d + 3]! < 16) continue;
        for (let c = 0; c < 4; c += 1) if (frame.data[d + c] !== image.data[s + c]) changed += 1;
        if (frame.data[d + 3]! < 255) partial += 1;
      }
    }
    expect(changed).toBe(0);
    expect(partial).toBeGreaterThan(1000);
  });
});
