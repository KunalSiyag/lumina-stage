import { describe, expect, it } from 'vitest';
import {
  ALPHA_THRESHOLD,
  alphaBounds,
  alphaCentroidX,
  alphaHistogram,
  alphaStats,
  clearFaintAlpha,
  countContent,
  footRow,
  hasPartialAlpha,
} from '../../../../src/shared/pipeline/alpha';
import { blank, fillRect, getPixel, setPixel } from '../../../fixtures/synthetic';

describe('alpha threshold', () => {
  it('treats alpha 15 as empty and alpha 16 as content', () => {
    expect(ALPHA_THRESHOLD).toBe(16);
    const image = blank(4, 1);
    setPixel(image, 0, 0, [255, 0, 0, 15]);
    setPixel(image, 1, 0, [255, 0, 0, 16]);
    expect(countContent(image)).toBe(1);
    expect(alphaBounds(image)).toEqual({ x: 1, y: 0, w: 1, h: 1 });
  });

  it('alphaBounds is null for an empty image and exact for a rectangle', () => {
    expect(alphaBounds(blank(5, 5))).toBeNull();
    const image = blank(10, 8);
    fillRect(image, 3, 2, 4, 5, [1, 2, 3, 255]);
    setPixel(image, 0, 0, [9, 9, 9, 15]);
    expect(alphaBounds(image)).toEqual({ x: 3, y: 2, w: 4, h: 5 });
  });

  it('footRow is the lowest content row and ignores faint pixels below it', () => {
    const image = blank(6, 10);
    fillRect(image, 1, 1, 3, 5, [0, 0, 0, 255]);
    fillRect(image, 0, 8, 6, 1, [0, 0, 0, 15]);
    expect(footRow(image)).toBe(5);
    expect(footRow(blank(3, 3))).toBe(-1);
  });

  it('alphaCentroidX weights columns by alpha over content pixels only', () => {
    const image = blank(10, 2);
    fillRect(image, 2, 0, 1, 2, [0, 0, 0, 100]);
    fillRect(image, 6, 0, 1, 2, [0, 0, 0, 255]);
    const expected = (2.5 * 100 + 6.5 * 255) / (100 + 255);
    expect(alphaCentroidX(image)).toBeCloseTo(expected, 10);
    expect(alphaCentroidX(blank(2, 2))).toBeNull();
  });

  it('alphaHistogram counts every pixel once', () => {
    const image = blank(3, 2);
    setPixel(image, 0, 0, [0, 0, 0, 255]);
    setPixel(image, 1, 0, [0, 0, 0, 255]);
    setPixel(image, 2, 0, [0, 0, 0, 7]);
    const histogram = alphaHistogram(image);
    expect(histogram).toHaveLength(256);
    expect([histogram[0], histogram[7], histogram[255]]).toEqual([3, 1, 2]);
    expect(histogram.reduce((a, b) => a + b, 0)).toBe(6);
  });

  it('clearFaintAlpha zeroes pixels under the threshold, keeps the rest byte for byte, and copies', () => {
    const image = blank(3, 1);
    setPixel(image, 0, 0, [10, 20, 30, 15]);
    setPixel(image, 1, 0, [10, 20, 30, 16]);
    setPixel(image, 2, 0, [10, 20, 30, 255]);
    const cleaned = clearFaintAlpha(image);
    expect(getPixel(cleaned, 0, 0)).toEqual([0, 0, 0, 0]);
    expect(getPixel(cleaned, 1, 0)).toEqual([10, 20, 30, 16]);
    expect(getPixel(cleaned, 2, 0)).toEqual([10, 20, 30, 255]);
    expect(getPixel(image, 0, 0)).toEqual([10, 20, 30, 15]);
  });

  it('alphaStats counts empty, soft, solid and content pixels and reports the content box', () => {
    const image = blank(6, 4);
    fillRect(image, 1, 1, 3, 2, [9, 9, 9, 255]);
    setPixel(image, 5, 3, [9, 9, 9, 200]);
    setPixel(image, 0, 0, [9, 9, 9, 15]);
    setPixel(image, 4, 0, [9, 9, 9, 16]);
    expect(alphaStats(image)).toEqual({
      total: 24,
      transparent: 24 - 6 - 3,
      partial: 3,
      opaque: 6,
      content: 8,
      bounds: { x: 1, y: 0, w: 5, h: 4 },
    });
  });

  it('alphaStats on an image with no content reports a null box and no solid pixels', () => {
    const image = blank(3, 3);
    setPixel(image, 1, 1, [1, 2, 3, 15]);
    expect(alphaStats(image)).toEqual({ total: 9, transparent: 8, partial: 1, opaque: 0, content: 0, bounds: null });
  });

  it('hasPartialAlpha tells opaque-or-empty from partial', () => {
    const image = blank(2, 1);
    setPixel(image, 0, 0, [1, 1, 1, 255]);
    expect(hasPartialAlpha(image)).toBe(false);
    setPixel(image, 1, 0, [1, 1, 1, 254]);
    expect(hasPartialAlpha(image)).toBe(true);
  });
});
