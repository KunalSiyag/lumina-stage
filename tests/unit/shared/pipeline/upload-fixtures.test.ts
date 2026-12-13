import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { extractFrames, sliceStrip } from '../../../../src/shared/pipeline/slice';
import {
  ANCHOR_FIGURE,
  STRIP_TOUCHING,
  STRIP_UNEVEN_4,
  UPLOAD_FIXTURES,
  buildAnchorFigure,
  buildStripTouching,
  buildStripUneven4,
} from '../../../fixtures/upload/builders';
import { floodLabels, readPng, scanBounds } from '../../../fixtures/synthetic';

const dir = path.resolve(__dirname, '../../../fixtures/upload');
const load = (name: string) => readPng(path.join(dir, name));

describe('committed upload fixtures', () => {
  it.each(Object.keys(UPLOAD_FIXTURES))('%s is exactly what the deterministic builder draws', (name) => {
    const committed = load(name);
    const built = UPLOAD_FIXTURES[name as keyof typeof UPLOAD_FIXTURES]();
    expect([committed.width, committed.height]).toEqual([built.width, built.height]);
    expect(Buffer.from(committed.data).equals(Buffer.from(built.data))).toBe(true);
    expect(buildAnchorFigure().data).toEqual(buildAnchorFigure().data);
  });

  it('anchor-figure.png: a full-body RGBA figure on transparency, uncropped, with alpha 0, partial and 255', () => {
    const image = load('anchor-figure.png');
    expect([image.width, image.height]).toEqual([ANCHOR_FIGURE.width, ANCHOR_FIGURE.height]);
    const seen = new Set<number>();
    for (let i = 3; i < image.data.length; i += 4) seen.add(image.data[i]!);
    expect(seen.has(0)).toBe(true);
    expect(seen.has(255)).toBe(true);
    expect([...seen].some((a) => a > 0 && a < 255)).toBe(true);
    const box = scanBounds(image, { x0: 0, x1: image.width })!;
    expect(box.x).toBeGreaterThanOrEqual(8);
    expect(box.y).toBeGreaterThanOrEqual(8);
    expect(image.width - (box.x + box.w)).toBeGreaterThanOrEqual(8);
    expect(image.height - (box.y + box.h)).toBeGreaterThanOrEqual(8);
    expect(box.h).toBeGreaterThan(280);
    expect(floodLabels(image).count).toBe(1);
    expect(sliceStrip(image, { requested: 1 })).toMatchObject({ found: 1, status: 'match' });
  });

  it('strip-uneven-4.png: four unevenly spaced figures with detached parts that merge, plus specks', () => {
    const image = load('strip-uneven-4.png');
    expect([image.width, image.height]).toEqual([1024, 256]);
    const centres = STRIP_UNEVEN_4.figures.map((f) => f.cx);
    const gaps = centres.slice(1).map((c, i) => c - centres[i]!);
    expect(new Set(gaps).size).toBe(3);
    // Independent expectation: scan a column band around each known figure centre (no labelling).
    const expected = centres.map((cx) => scanBounds(image, { x0: cx - 90, x1: cx + 90 })!);
    const result = sliceStrip(image, { requested: 4 });
    expect(result.boxes).toEqual(expected);
    expect(result).toMatchObject({ found: 4, status: 'match', rows: 1, specksDropped: 3, partsMerged: 5, strays: 0 });
    // Every detached part lies outside the body-only extent, so merging really changed the boxes.
    const bodyOnly = floodLabels(image);
    expect(bodyOnly.count).toBeGreaterThan(4 + 3);
  });

  it('strip-touching.png: figures 2 and 3 form one shape, so automatic slicing finds 3 of 4 whatever the join distance', () => {
    const image = load('strip-touching.png');
    expect([image.width, image.height]).toEqual([1024, 256]);
    const big = new Map<number, number>();
    const { labels } = floodLabels(image);
    for (const id of labels) if (id > 0) big.set(id, (big.get(id) ?? 0) + 1);
    expect([...big.values()].filter((area) => area > 1000)).toHaveLength(3);
    for (const joinDistance of [0, 20, 60, 90]) {
      const result = sliceStrip(image, { requested: 4, joinDistance });
      expect(result.found).toBe(3);
      expect(result.status).toBe('mismatch');
      expect(result.message).toBe('requested 4, found 3');
    }
  });

  it('strip-touching.png can be recovered with four manual boxes that cut between figures 2 and 3', () => {
    const image = load('strip-touching.png');
    const cuts = [0, 254, 430, 640, 1024];
    const boxes = cuts.slice(0, -1).map((x, i) => ({ x, y: 0, w: cuts[i + 1]! - x, h: image.height }));
    const frames = extractFrames(image, boxes);
    expect(frames).toHaveLength(4);
    let total = 0;
    for (const frame of frames) {
      let content = 0;
      for (let i = 3; i < frame.data.length; i += 4) if (frame.data[i]! >= 16) content += 1;
      expect(content).toBeGreaterThan(1000);
      total += content;
    }
    let all = 0;
    for (let i = 3; i < image.data.length; i += 4) if (image.data[i]! >= 16) all += 1;
    expect(total).toBe(all);
    expect(STRIP_TOUCHING.figures).toHaveLength(4);
    expect(buildStripTouching().data).toEqual(buildStripTouching().data);
    expect(buildStripUneven4().data).toEqual(buildStripUneven4().data);
    expect(fs.existsSync(path.join(dir, 'strip-touching.png'))).toBe(true);
  });
});
