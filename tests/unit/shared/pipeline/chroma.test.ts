import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  chromaCutout,
  cutout,
  detectKeyColour,
  hasUsableAlpha,
} from '../../../../src/shared/pipeline/chroma';
import { blank, fillRect, getPixel, pngBytes, setPixel, writePng } from '../../../fixtures/synthetic';

/** A painted key green, deliberately not a pure (0, 255, 0) chroma green. */
const KEY: readonly [number, number, number] = [8, 162, 24];
const SUBJECT: readonly [number, number, number] = [200, 60, 40];
/** Exact 50% blend of SUBJECT over KEY: the antialiased edge colour. */
const BLEND: readonly [number, number, number] = [104, 111, 32];

/**
 * VAL-PHOTO-002 fixture: one opaque painted-key background, four subject pixels whose alphas are
 * 0, 8, 128 and 255. The full-alpha pixel carries the key colour, so a chroma pass would remove it.
 */
function alphaFirstFixture() {
  const image = blank(24, 16);
  fillRect(image, 0, 0, 24, 16, [...KEY, 255]);
  setPixel(image, 4, 4, [...SUBJECT, 0]);
  setPixel(image, 5, 4, [...SUBJECT, 8]);
  setPixel(image, 6, 4, [30, 20, 220, 128]);
  setPixel(image, 7, 4, [...KEY, 255]);
  return image;
}

/**
 * VAL-PHOTO-003 fixture: a fully opaque 40x30 image. Everything is the painted key except a 20x14
 * subject block (x 10..29, y 8..21) with its left column replaced by a 50% key blend and a 3x2 key
 * patch (x 14..16, y 11..12) fully enclosed by subject pixels. The silhouette never touches the border.
 */
function opaqueFallbackFixture() {
  const image = blank(40, 30);
  fillRect(image, 0, 0, 40, 30, [...KEY, 255]);
  fillRect(image, 10, 8, 20, 14, [...SUBJECT, 255]);
  fillRect(image, 14, 11, 3, 2, [...KEY, 255]);
  for (let y = 8; y <= 21; y += 1) setPixel(image, 10, y, [...BLEND, 255]);
  return image;
}

/** Counts how many pixels carry each alpha value; written by hand, not via a pipeline helper. */
function alphaCensus(image: { data: Uint8ClampedArray }): Map<number, number> {
  const census = new Map<number, number>();
  for (let i = 3; i < image.data.length; i += 4) {
    const a = image.data[i]!;
    census.set(a, (census.get(a) ?? 0) + 1);
  }
  return census;
}

describe('cutout selection', () => {
  it('reports usable alpha exactly when any pixel is not fully opaque', () => {
    expect(hasUsableAlpha(alphaFirstFixture())).toBe(true);
    expect(hasUsableAlpha(opaqueFallbackFixture())).toBe(false);
    const almostOpaque = blank(4, 4);
    fillRect(almostOpaque, 0, 0, 4, 4, [1, 2, 3, 255]);
    setPixel(almostOpaque, 0, 0, [1, 2, 3, 254]);
    expect(hasUsableAlpha(almostOpaque)).toBe(true);
    expect(hasUsableAlpha(blank(3, 3))).toBe(true); // a fully transparent image still has alpha
  });

  it('VAL-PHOTO-002 existing alpha takes precedence over chroma removal', () => {
    const image = alphaFirstFixture();
    const before = new Uint8ClampedArray(image.data);
    const fallback = vi.fn();
    const result = cutout(image, { fallback });

    expect(fallback).toHaveBeenCalledTimes(0);
    expect(result.path).toBe('alpha');
    expect(result.key).toBeNull();
    expect(result.removed).toBe(2); // the alpha 0 and alpha 8 pixels are cleared
    expect(result.unmixedEdges).toBe(0);

    // Output alpha 0, 0, 128 and 255 for the input alphas 0, 8, 128 and 255.
    expect(getPixel(result.image, 4, 4)).toEqual([0, 0, 0, 0]);
    expect(getPixel(result.image, 5, 4)).toEqual([0, 0, 0, 0]);
    expect(getPixel(result.image, 6, 4)).toEqual([30, 20, 220, 128]);
    expect(getPixel(result.image, 7, 4)).toEqual([8, 162, 24, 255]);

    // The semi-transparent subject RGB survives byte for byte.
    const source = getPixel(image, 6, 4);
    const kept = getPixel(result.image, 6, 4);
    expect([kept[0], kept[1], kept[2]]).toEqual([source[0], source[1], source[2]]);

    // The opaque key-coloured foreground pixel is not keyed out by colour alone.
    expect(getPixel(result.image, 7, 4)[3]).toBe(255);

    // The default fallback is not invoked either; the result is the same without injection.
    const plain = cutout(alphaFirstFixture());
    expect(plain.path).toBe('alpha');
    expect([...plain.image.data]).toEqual([...result.image.data]);

    expect(new Uint8ClampedArray(image.data)).toEqual(before);
  });

  it('VAL-PHOTO-003 chroma fallback detects the painted key and protects enclosed subject colour', () => {
    const image = opaqueFallbackFixture();
    const before = new Uint8ClampedArray(image.data);
    const result = cutout(image);

    expect(result.path).toBe('chroma');
    expect(result.key).toEqual([8, 162, 24]);
    expect(result.removed).toBe(920); // 1200 pixels minus the 280 subject block pixels

    // Exterior background fully transparent, interior fully opaque, the 14 blend pixels at 128.
    const census = alphaCensus(result.image);
    expect(census.get(0)).toBe(920);
    expect(census.get(128)).toBe(14);
    expect(census.get(255)).toBe(266); // 260 pure subject + 6 enclosed patch
    expect([...census.keys()].sort((a, b) => a - b)).toEqual([0, 128, 255]);

    // The border and the background around the subject are gone.
    expect(getPixel(result.image, 0, 0)).toEqual([0, 0, 0, 0]);
    expect(getPixel(result.image, 9, 15)).toEqual([0, 0, 0, 0]);
    expect(getPixel(result.image, 39, 29)).toEqual([0, 0, 0, 0]);

    // Key-coloured pixels enclosed by the subject stay opaque with their own colour.
    expect(getPixel(result.image, 14, 11)).toEqual([8, 162, 24, 255]);
    expect(getPixel(result.image, 16, 12)).toEqual([8, 162, 24, 255]);
    expect(getPixel(result.image, 13, 12)).toEqual([200, 60, 40, 255]);

    // Pure subject ring pixels adjacent to the removed background come through unchanged.
    expect(getPixel(result.image, 29, 21)).toEqual([200, 60, 40, 255]);
    expect(getPixel(result.image, 11, 9)).toEqual([200, 60, 40, 255]);

    // The antialiased edge column recovers partial alpha and un-mixed RGB: no green fringe survives.
    for (let y = 8; y <= 21; y += 1) {
      expect(getPixel(result.image, 10, y)).toEqual([200, 60, 40, 128]);
    }
    expect(getPixel(result.image, 10, 9)[1]).toBe(60); // the blend's green (111) is gone

    expect(new Uint8ClampedArray(image.data)).toEqual(before);

    fs.mkdirSync(path.join(os.tmpdir(), 'lumina-m6-cutout'), { recursive: true });
    writePng(path.join(os.tmpdir(), 'lumina-m6-cutout', 'photo-cutout.png'), result.image);
    expect(pngBytes(result.image).length).toBeGreaterThan(100);
  });

  it('infers the key from border colours even when non-key pixels sit on the border', () => {
    const image = opaqueFallbackFixture();
    setPixel(image, 0, 5, [...SUBJECT, 255]);
    setPixel(image, 39, 12, [...SUBJECT, 255]);
    setPixel(image, 18, 0, [...SUBJECT, 255]);
    const result = cutout(image);

    expect(result.key).toEqual([8, 162, 24]);
    // The three subject-coloured border pixels are not key and are not removed.
    expect(result.removed).toBe(917);
    expect(getPixel(result.image, 0, 5)).toEqual([200, 60, 40, 255]);
    expect(getPixel(result.image, 39, 12)).toEqual([200, 60, 40, 255]);
    expect(getPixel(result.image, 18, 0)).toEqual([200, 60, 40, 255]);
    expect(detectKeyColour(image)).toEqual([8, 162, 24]);
  });

  it('tolerance decides background membership independently per pixel', () => {
    const image = opaqueFallbackFixture();
    setPixel(image, 5, 25, [20, 150, 30, 255]); // widest-channel distance 12 from the key

    const loose = cutout(image);
    expect(loose.path).toBe('chroma');
    expect(getPixel(loose.image, 5, 25)).toEqual([0, 0, 0, 0]);
    expect(loose.removed).toBe(920); // the off-key pixel joins the same flood, so the count holds

    setPixel(image, 5, 25, [10, 160, 25, 255]); // distance 2: inside the default tolerance, outside 0
    const strict = cutout(image, { tolerance: 0 });
    expect(getPixel(strict.image, 5, 25)).toEqual([10, 160, 25, 255]);
    expect(strict.removed).toBe(919); // only the exact key pixels go; the off-key pixel stays
    expect(chromaCutout(image, { tolerance: 0 }).tolerance).toBe(0);

    // edgeBand 0 is the hard cut: the blend column keeps its painted colour and full alpha.
    const hard = cutout(opaqueFallbackFixture(), { edgeBand: 0 });
    expect(getPixel(hard.image, 10, 9)).toEqual([104, 111, 32, 255]);
    expect(hard.unmixedEdges).toBe(0);
  });

  it('accepts a manual key and reports where the key came from', () => {
    const image = opaqueFallbackFixture();
    const result = chromaCutout(image, { key: BLEND, tolerance: 8 });
    expect(result.key).toEqual([104, 111, 32]);
    // The border is key green, 96 away from the manual key: no border pixel is background, so the flood never starts.
    expect(result.removed).toBe(0);
    expect(alphaCensus(result.image).get(255)).toBe(1200);

    const manual = cutout(image, { key: KEY, tolerance: 0 });
    expect(manual.path).toBe('chroma');
    expect(manual.key).toEqual([8, 162, 24]);
    expect(manual.removed).toBe(920);
  });

  it('is deterministic and leaves the source untouched', () => {
    const image = opaqueFallbackFixture();
    const before = new Uint8ClampedArray(image.data);
    const first = cutout(image);
    const second = cutout(image);
    expect([...first.image.data]).toEqual([...second.image.data]);
    expect([...first.image.data]).not.toEqual([...image.data]);
    expect(new Uint8ClampedArray(image.data)).toEqual(before);
  });

  it('rejects invalid options and buffers', () => {
    const image = opaqueFallbackFixture();
    expect(() => cutout(image, { tolerance: -1 })).toThrow(RangeError);
    expect(() => cutout(image, { tolerance: 1.5 })).toThrow(RangeError);
    expect(() => cutout(image, { key: [-1, 0, 0] })).toThrow(RangeError);
    expect(() => cutout(image, { key: [0, 0] as unknown as [number, number, number] })).toThrow(RangeError);
    expect(() => cutout(image, { key: [0, 0, 256] })).toThrow(RangeError);
    expect(() => cutout(image, { edgeBand: -1 })).toThrow(RangeError);
    expect(() => cutout(image, { edgeBand: 1.5 })).toThrow(RangeError);
    expect(() =>
      cutout({ width: 4, height: 4, data: new Uint8ClampedArray(10) }),
    ).toThrow(RangeError);
  });

  it('clears a fully transparent image on the alpha path without running chroma', () => {
    const empty = blank(5, 5);
    const fallback = vi.fn();
    const result = cutout(empty, { fallback });
    expect(fallback).toHaveBeenCalledTimes(0);
    expect(result.path).toBe('alpha');
    expect(result.removed).toBe(25); // every alpha-0 pixel counts as cleared
    expect([...result.image.data]).toEqual([...empty.data]);
  });
});
