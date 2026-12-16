import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  IDLE_BOB_FRAME_COUNT,
  WALK_CYCLE_FRAME_COUNT,
  buildCycle,
  buildPhotoCycles,
  type CycleMotion,
  type CycleResult,
} from '../../../../src/shared/pipeline/cycles';
import { alphaBounds } from '../../../../src/shared/pipeline/alpha';
import { cropImage, type RgbaImage } from '../../../../src/shared/image/rgba';
import { blank, fillRect, getPixel, pngBytes, setPixel, writePng } from '../../../fixtures/synthetic';

/** A photo cutout: a 24x24 subject with partial-alpha pixels, sitting inside a larger transparent canvas. */
function photoFigure(): RgbaImage {
  const image = blank(48, 40);
  fillRect(image, 10, 8, 24, 24, [200, 60, 40, 255]);
  setPixel(image, 12, 10, [200, 60, 40, 128]);
  setPixel(image, 31, 30, [30, 20, 220, 200]);
  return image;
}

/** Independent alpha-weighted centroid helpers (they share no code with the pipeline). */
function centroid(image: RgbaImage, axis: 'x' | 'y'): number | null {
  let weight = 0;
  let moment = 0;
  for (let y = 0; y < image.height; y += 1) {
    for (let x = 0; x < image.width; x += 1) {
      const a = image.data[(y * image.width + x) * 4 + 3]!;
      if (a < 16) continue;
      weight += a;
      moment += a * (axis === 'x' ? x + 0.5 : y + 0.5);
    }
  }
  return weight === 0 ? null : moment / weight;
}

/** The largest single-step change between adjacent samples, including the wrap from last back to first. */
function seamStep(values: number[]): { seam: number; worstInterior: number } {
  let worstInterior = 0;
  for (let i = 0; i + 1 < values.length; i += 1) worstInterior = Math.max(worstInterior, Math.abs(values[i + 1]! - values[i]!));
  const seam = Math.abs(values[0]! - values[values.length - 1]!);
  return { seam, worstInterior };
}

function assertPeriodicSeam(motion: CycleMotion[]): void {
  for (const key of ['bobY', 'scaleX', 'scaleY', 'leanX'] as const) {
    const { seam, worstInterior } = seamStep(motion.map((m) => m[key]));
    // The modulation is sampled from one periodic function, so closing the loop is one ordinary step.
    expect(seam).toBeLessThanOrEqual(worstInterior + 1e-9);
  }
}

function expectRestPoseExact(cycle: CycleResult, source: RgbaImage, subject: { x: number; y: number; w: number; h: number }): void {
  const anchorX = Math.floor((cycle.cell.w - subject.w) / 2);
  const expected = { x: anchorX, y: cycle.baselineY + 1 - subject.h, w: subject.w, h: subject.h };
  expect(alphaBounds(cycle.frames[0]!)).toEqual(expected);
  // Frame 0 is the identity transform, so the premultiplied sampler must reproduce the subject byte for byte.
  expect(cropImage(cycle.frames[0]!, expected)).toEqual(cropImage(source, subject));
}

function writeContactSheet(name: string, cycle: CycleResult): void {
  const dir = path.join(os.tmpdir(), 'lumina-m6-cutout');
  fs.mkdirSync(dir, { recursive: true });
  const sheet = blank(cycle.cell.w * cycle.frames.length, cycle.cell.h);
  cycle.frames.forEach((frame, i) => {
    for (let y = 0; y < cycle.cell.h; y += 1) {
      for (let x = 0; x < cycle.cell.w; x += 1) {
        const at = getPixel(frame, x, y);
        if (at[3] === 0) continue;
        sheet.data.set(at, (y * sheet.width + i * cycle.cell.w + x) * 4);
      }
    }
  });
  writePng(path.join(dir, name), sheet);
  expect(pngBytes(sheet).length).toBeGreaterThan(100);
}

describe('photo cycles (built locally, no generation)', () => {
  it('builds the idle bob as six equal cells with a shared bottom-centre pivot and no empty frames', () => {
    const source = photoFigure();
    const idle = buildCycle(source, 'idle');

    expect(idle.kind).toBe('idle');
    expect(idle.frameCount).toBe(IDLE_BOB_FRAME_COUNT);
    expect(IDLE_BOB_FRAME_COUNT).toBe(6);
    expect(idle.frames).toHaveLength(6);
    expect(idle.subject).toEqual({ x: 10, y: 8, w: 24, h: 24 });

    // Fixed equal-size cells, rounded up to a multiple of 16 like every project cell.
    expect(new Set(idle.frames.map((f) => `${f.width}x${f.height}`))).toEqual(new Set([`${idle.cell.w}x${idle.cell.h}`]));
    expect(idle.cell.w % 16).toBe(0);
    expect(idle.cell.h % 16).toBe(0);
    expect(idle.cell.w).toBeGreaterThanOrEqual(24);
    expect(idle.cell.h).toBeGreaterThanOrEqual(24 + 3);

    // Shared bottom-centre pivot, one baseline, and a crisp rest pose in frame 0.
    expect(idle.pivot).toEqual({ x: 0.5, y: 1 });
    expect(idle.pivotPx).toEqual({ x: idle.cell.w / 2, y: idle.cell.h });
    expect(idle.baselineY).toBe(idle.cell.h - 3);
    expectRestPoseExact(idle, source, { x: 10, y: 8, w: 24, h: 24 });

    // No empty frames.
    for (const frame of idle.frames) expect(alphaBounds(frame)).not.toBeNull();
  });

  it('modulates the idle bob periodically: bob plus squash and stretch, closed loop, visible motion', () => {
    const idle = buildCycle(photoFigure(), 'idle');
    const { motion } = idle;
    const bob = Math.max(2, 24 * 0.04);
    const squash = 0.03;

    expect(motion[0]!.bobY).toBe(0);
    expect(motion[0]!.scaleY).toBe(1);
    expect(motion[0]!.scaleX).toBe(1);
    expect(motion[0]!.leanX).toBe(0);
    // Highest point: stretch plus bob in step.
    expect(motion[2]!.bobY).toBeCloseTo(-bob * Math.sin((2 * Math.PI * 2) / 6), 9);
    expect(motion[2]!.scaleY).toBeCloseTo(1 + squash * Math.sin((2 * Math.PI * 2) / 6), 9);
    expect(motion.every((m) => m.leanX === 0)).toBe(true);
    expect(motion[4]!.bobY).toBeGreaterThan(0); // the squash half of the bob dips below rest
    expect(motion[4]!.scaleY).toBeLessThan(1);
    assertPeriodicSeam(motion);

    // The bobbed frames visibly move and differ from the rest pose.
    expect([...idle.frames[2]!.data]).not.toEqual([...idle.frames[0]!.data]);
    expect(centroid(idle.frames[2]!, 'y')).toBeLessThan(centroid(idle.frames[0]!, 'y')!);
    expect(centroid(idle.frames[4]!, 'y')).toBeGreaterThan(centroid(idle.frames[0]!, 'y')!);
  });

  it('builds the walk cycle as eight frames with alternating lean plus periodic bob', () => {
    const source = photoFigure();
    const walk = buildCycle(source, 'walk');

    expect(walk.frameCount).toBe(WALK_CYCLE_FRAME_COUNT);
    expect(WALK_CYCLE_FRAME_COUNT).toBe(8);
    expect(walk.frames).toHaveLength(8);
    expectRestPoseExact(walk, source, { x: 10, y: 8, w: 24, h: 24 });

    const { motion } = walk;
    const lean = Math.max(2, 24 * 0.06);
    expect(motion[0]!.leanX).toBe(0);
    expect(motion[0]!.bobY).toBe(0);
    expect(motion[2]!.leanX).toBeCloseTo(lean, 9); // lean right
    expect(motion[6]!.leanX).toBeCloseTo(-lean, 9); // lean left
    expect(motion[4]!.leanX).toBeCloseTo(0, 9);
    expect(motion.every((m) => m.scaleX === 1 && m.scaleY === 1)).toBe(true); // walk never scales
    expect(motion.every((m) => m.bobY <= 1e-9)).toBe(true); // the walk bobs up only

    // Two bobs per full lean cycle, both periodic across the loop seam.
    expect(motion[2]!.bobY).toBeCloseTo(motion[6]!.bobY, 9);
    assertPeriodicSeam(motion);

    // The lean visibly shifts the silhouette left and right of the rest pose.
    const rest = centroid(walk.frames[0]!, 'x')!;
    expect(centroid(walk.frames[2]!, 'x')!).toBeGreaterThan(rest);
    expect(centroid(walk.frames[6]!, 'x')!).toBeLessThan(rest);
    for (const frame of walk.frames) expect(alphaBounds(frame)).not.toBeNull();
  });

  it('builds both cycles with one shared cell and pivot so they can share a sheet', () => {
    const source = photoFigure();
    const both = buildPhotoCycles(source);

    expect(both.idle.frameCount).toBe(6);
    expect(both.walk.frameCount).toBe(8);
    expect(both.idle.cell).toEqual(both.walk.cell);
    expect(both.cell).toEqual(both.idle.cell);
    expect(both.cell.w % 16).toBe(0);
    expect(both.cell.h % 16).toBe(0);
    expect(both.idle.pivotPx).toEqual({ x: both.cell.w / 2, y: both.cell.h });
    expect(both.walk.pivotPx).toEqual(both.idle.pivotPx);
    expect(both.idle.baselineY).toBe(both.walk.baselineY);

    for (const frame of [...both.idle.frames, ...both.walk.frames]) {
      expect(frame.width).toBe(both.cell.w);
      expect(frame.height).toBe(both.cell.h);
      expect(alphaBounds(frame)).not.toBeNull();
    }
    // Both cycles rest on the same frame-0 pose.
    expect([...both.idle.frames[0]!.data]).toEqual([...both.walk.frames[0]!.data]);
  });

  it('keeps a provided cell when it fits and grows it when it does not', () => {
    const source = photoFigure();
    const roomy = buildCycle(source, 'idle', { cell: { w: 64, h: 64 } });
    expect(roomy.cell).toEqual({ w: 64, h: 64 });
    expect(roomy.frames.every((f) => f.width === 64 && f.height === 64)).toBe(true);

    const tight = buildCycle(source, 'idle', { cell: { w: 16, h: 16 } });
    expect(tight.cell).toEqual(buildCycle(source, 'idle').cell); // grows to the required multiple of 16
  });

  it('is deterministic and never mutates the source', () => {
    const source = photoFigure();
    const before = new Uint8ClampedArray(source.data);
    const first = buildPhotoCycles(source);
    const second = buildPhotoCycles(source);
    expect(first.idle.frames.map((f) => [...f.data])).toEqual(second.idle.frames.map((f) => [...f.data]));
    expect(first.walk.frames.map((f) => [...f.data])).toEqual(second.walk.frames.map((f) => [...f.data]));
    expect(new Uint8ClampedArray(source.data)).toEqual(before);
  });

  it('writes contact sheets for manual review', () => {
    const both = buildPhotoCycles(photoFigure());
    writeContactSheet('idle-bob-contact-sheet.png', both.idle);
    writeContactSheet('walk-cycle-contact-sheet.png', both.walk);
  });

  it('rejects empty subjects, unknown kinds and bad options', () => {
    expect(() => buildCycle(blank(10, 10), 'idle')).toThrow(RangeError);
    expect(() => buildPhotoCycles(blank(10, 10))).toThrow(RangeError);
    expect(() => buildCycle(photoFigure(), 'nope' as 'idle')).toThrow(RangeError);
    expect(() => buildCycle(photoFigure(), 'idle', { bob: -0.1 })).toThrow(RangeError);
    expect(() => buildCycle(photoFigure(), 'idle', { squash: 2 })).toThrow(RangeError);
    expect(() => buildCycle(photoFigure(), 'walk', { lean: -1 })).toThrow(RangeError);
    expect(() => buildCycle(photoFigure(), 'idle', { cell: { w: 0, h: 16 } })).toThrow(RangeError);
  });
});
