import { describe, expect, it } from 'vitest';
import { layerAmplitudes, layerOffset, MAX_PARALLAX, planeScale } from '../../../../src/studio/parallax/motion';

function bandRanges(zNear: number, zFar: number, bands: number): { near: number; far: number }[] {
  const step = (zFar - zNear) / bands;
  return Array.from({ length: bands }, (_, i) => ({ near: zNear + i * step, far: zNear + (i + 1) * step }));
}

describe('layerAmplitudes', () => {
  it('is strictly decreasing near-to-far and bounded by the maximum, on the meadow scale', () => {
    const amps = layerAmplitudes(bandRanges(0, 1, 4));
    expect(amps).toHaveLength(4);
    expect(amps[0]).toBeCloseTo(MAX_PARALLAX, 12);
    for (let i = 1; i < amps.length; i += 1) {
      expect(amps[i]!).toBeGreaterThan(0);
      expect(amps[i]!).toBeLessThan(amps[i - 1]!);
      expect(amps[i]!).toBeLessThanOrEqual(MAX_PARALLAX + 1e-9);
    }
  });

  it('stays strictly decreasing on a metric stage scale with a nonzero near plane', () => {
    const amps = layerAmplitudes(bandRanges(1.8, 11.5, 4));
    expect(amps[0]).toBeCloseTo(MAX_PARALLAX, 12);
    expect(amps[3]!).toBeGreaterThan(0);
    expect(amps[3]!).toBeLessThan(amps[2]!);
    expect(amps[2]!).toBeLessThan(amps[1]!);
    expect(amps[1]!).toBeLessThan(amps[0]!);
  });

  it('falls back to index spacing when every band sits at the same z (a constant depth map)', () => {
    const bands = [{ near: 2, far: 2 }, { near: 2, far: 2 }, { near: 2, far: 2 }];
    const amps = layerAmplitudes(bands);
    expect(amps).toHaveLength(3);
    expect(amps[0]).toBeCloseTo(MAX_PARALLAX, 12);
    expect(amps[1]).toBeCloseTo((MAX_PARALLAX * 2) / 3, 12);
    expect(amps[2]).toBeCloseTo(MAX_PARALLAX / 3, 12);
  });

  it('falls back when band midpoints are not positive, so ratios can never invert', () => {
    const bands = [{ near: -2, far: -1 }, { near: -1, far: 0 }, { near: 0, far: 1 }];
    const amps = layerAmplitudes(bands);
    expect(amps[0]!).toBeGreaterThan(amps[1]!);
    expect(amps[1]!).toBeGreaterThan(amps[2]!);
    expect(amps[2]!).toBeGreaterThan(0);
  });
});

describe('layerOffset', () => {
  it('moves every visible layer when the pointer moves right and down', () => {
    const pointer = { x: 0.6, y: 0.5 };
    const near = layerOffset(0.09, pointer);
    const far = layerOffset(0.01, pointer);
    expect(near.x).not.toBe(0);
    expect(near.y).not.toBe(0);
    expect(far.x).not.toBe(0);
    expect(far.y).not.toBe(0);
  });

  it('gives the nearer layer strictly more displacement than the farther layer on both axes', () => {
    const pointer = { x: 0.75, y: -0.5 };
    const nearAmp = 0.09;
    const farAmp = 0.012;
    const near = layerOffset(nearAmp, pointer);
    const far = layerOffset(farAmp, pointer);
    expect(Math.abs(near.x)).toBeGreaterThan(Math.abs(far.x));
    expect(Math.abs(near.y)).toBeGreaterThan(Math.abs(far.y));
    // The camera follows the pointer: content slides the opposite way on both axes.
    expect(Math.sign(near.x)).toBe(-Math.sign(pointer.x));
    expect(Math.sign(near.y)).toBe(-Math.sign(pointer.y));
  });

  it('is exactly neutral at the centre pointer on every layer', () => {
    expect(layerOffset(0.09, { x: 0, y: 0 })).toEqual({ x: 0, y: 0 });
    expect(layerOffset(0.01, { x: 0, y: 0 })).toEqual({ x: 0, y: 0 });
  });
});

describe('planeScale', () => {
  it('covers the largest offset a layer can take, with margin', () => {
    for (let step = 1; step <= 6; step += 1) {
      const amp = (MAX_PARALLAX * step) / 6;
      const offset = layerOffset(amp, { x: 1, y: 1 });
      // Clip space spans 2 per axis, so a half-extent of `scale` must exceed 1 + 2 * |offset|.
      expect(planeScale(amp)).toBeGreaterThan(1 + 2 * Math.abs(offset.x));
      expect(planeScale(amp)).toBeGreaterThan(1 + 2 * Math.abs(offset.y));
    }
    expect(planeScale(0)).toBe(1);
  });
});
