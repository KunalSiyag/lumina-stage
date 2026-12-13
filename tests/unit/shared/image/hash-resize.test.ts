import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { rgbaHash } from '../../../../src/shared/image/hash';
import { resizeRgba } from '../../../../src/shared/image/resize';
import { cloneImage, cropImage, imageBytes } from '../../../../src/shared/image/rgba';
import { blank, fillRect, getPixel, readPng, setPixel } from '../../../fixtures/synthetic';

describe('rgbaHash', () => {
  it('is the SHA-256 of exactly the raw width*height*4 bytes', async () => {
    const image = readPng(path.resolve(__dirname, '../../../../public/demo/fox-anchor.png'));
    const expected = crypto.createHash('sha256').update(Buffer.from(image.data)).digest('hex');
    expect(await rgbaHash(image)).toBe(expected);
    expect(expected).toMatch(/^[0-9a-f]{64}$/);
  });

  it('changes when a single alpha value changes and ignores unrelated typed-array views', async () => {
    const image = blank(8, 8);
    fillRect(image, 0, 0, 8, 8, [10, 20, 30, 255]);
    const before = await rgbaHash(image);
    const changed = cloneImage(image);
    changed.data[3 + 4 * 9] = 254;
    expect(await rgbaHash(changed)).not.toBe(before);
    const view = { width: 8, height: 8, data: new Uint8ClampedArray(image.data.buffer.slice(0)) };
    expect(await rgbaHash(view)).toBe(before);
  });

  it('hashes a subarray view by its own bytes only', async () => {
    const big = new Uint8ClampedArray(64);
    big.fill(9);
    const view = { width: 2, height: 2, data: big.subarray(16, 32) };
    const expected = crypto.createHash('sha256').update(Buffer.alloc(16, 9)).digest('hex');
    expect(await rgbaHash(view)).toBe(expected);
  });

  it('rejects a buffer whose length does not match the size', async () => {
    await expect(rgbaHash({ width: 3, height: 3, data: new Uint8ClampedArray(10) })).rejects.toThrow(/length/i);
  });
});

describe('rgba helpers', () => {
  it('cropImage copies the rectangle and refuses a box outside the image', () => {
    const image = blank(6, 4);
    setPixel(image, 3, 2, [1, 2, 3, 4]);
    const crop = cropImage(image, { x: 2, y: 1, w: 3, h: 2 });
    expect([crop.width, crop.height]).toEqual([3, 2]);
    expect(getPixel(crop, 1, 1)).toEqual([1, 2, 3, 4]);
    expect(crop.data.buffer).not.toBe(image.data.buffer);
    expect(() => cropImage(image, { x: 4, y: 0, w: 3, h: 1 })).toThrow(RangeError);
    expect(() => cropImage(image, { x: 0, y: 0, w: 0, h: 1 })).toThrow(RangeError);
  });

  it('imageBytes is a byte view over the pixel data', () => {
    const image = blank(2, 1);
    image.data.set([1, 2, 3, 4, 5, 6, 7, 8]);
    expect([...imageBytes(image)]).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });
});

describe('resizeRgba (premultiplied, deterministic)', () => {
  it('returns an identical copy when the size does not change', () => {
    const image = readPng(path.resolve(__dirname, '../../../../public/demo/fox-anchor.png'));
    const same = resizeRgba(image, image.width, image.height);
    expect(same.data).not.toBe(image.data);
    expect(Buffer.from(same.data).equals(Buffer.from(image.data))).toBe(true);
  });

  it('keeps a flat opaque colour exactly flat at any scale', () => {
    const image = blank(5, 4);
    fillRect(image, 0, 0, 5, 4, [200, 100, 50, 255]);
    for (const [w, h] of [[10, 8], [3, 2], [13, 7], [1, 1]] as const) {
      const out = resizeRgba(image, w, h);
      for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) expect(getPixel(out, x, y)).toEqual([200, 100, 50, 255]);
    }
  });

  it('keeps a flat semi-transparent colour: alpha and colour both unchanged', () => {
    const image = blank(4, 4);
    fillRect(image, 0, 0, 4, 4, [30, 160, 220, 128]);
    const out = resizeRgba(image, 8, 8);
    for (let y = 0; y < 8; y += 1) for (let x = 0; x < 8; x += 1) expect(getPixel(out, x, y)).toEqual([30, 160, 220, 128]);
  });

  it('does not bleed the colour hidden under transparent pixels (no dark or green fringe)', () => {
    const image = blank(8, 8);
    for (let i = 0; i < 64; i += 1) image.data.set([0, 255, 0, 0], i * 4);
    fillRect(image, 2, 2, 4, 4, [255, 0, 0, 255]);
    const out = resizeRgba(image, 24, 24);
    let edge = 0;
    for (let y = 0; y < 24; y += 1) {
      for (let x = 0; x < 24; x += 1) {
        const [r, g, b, a] = getPixel(out, x, y);
        if (a === 0) continue;
        if (a < 255) edge += 1;
        expect([r, g, b]).toEqual([255, 0, 0]);
      }
    }
    expect(edge).toBeGreaterThan(0);
  });

  it('averages an opaque black and white pair to mid grey and a half-covered pair to half alpha', () => {
    const pair = blank(2, 1);
    setPixel(pair, 0, 0, [0, 0, 0, 255]);
    setPixel(pair, 1, 0, [255, 255, 255, 255]);
    const grey = getPixel(resizeRgba(pair, 1, 1), 0, 0);
    expect(Math.abs(grey[0] - 127.5)).toBeLessThanOrEqual(1);
    expect(grey[3]).toBe(255);

    const half = blank(2, 1);
    setPixel(half, 0, 0, [255, 0, 0, 255]);
    setPixel(half, 1, 0, [0, 255, 0, 0]);
    const mixed = getPixel(resizeRgba(half, 1, 1), 0, 0);
    expect(mixed).toEqual([255, 0, 0, mixed[3]]);
    expect(Math.abs(mixed[3] - 127.5)).toBeLessThanOrEqual(1);
  });

  it('is deterministic and never mutates its input', async () => {
    const image = readPng(path.resolve(__dirname, '../../../../public/demo/fox-anchor.png'));
    const frozen = cloneImage(image);
    const a = resizeRgba(image, 351, 384);
    const b = resizeRgba(image, 351, 384);
    expect(Buffer.from(a.data).equals(Buffer.from(b.data))).toBe(true);
    expect(Buffer.from(image.data).equals(Buffer.from(frozen.data))).toBe(true);
    expect(fs.existsSync(path.resolve(__dirname, '../../../../public/demo/fox-anchor.png'))).toBe(true);
  });

  it('rejects non-positive or fractional target sizes', () => {
    const image = blank(4, 4);
    expect(() => resizeRgba(image, 0, 4)).toThrow(RangeError);
    expect(() => resizeRgba(image, 2.5, 4)).toThrow(RangeError);
  });
});
