import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RgbaImage } from '../../../../src/shared/image/rgba';
import { encodePng } from '../../../../src/shared/export/png';
import {
  DEFAULT_INFLATE_OPTIONS,
  NEUTRAL_NORMAL_RGB,
  convertNanoBananaNormal,
  euclideanDistanceTransform,
  flipNormalGreen,
  inflateNormalMap,
} from '../../../../src/shared/pipeline/normals';
import { buildAsymmetricSprite, referenceInflateNormalMap } from '../../../fixtures/normals/builders';
import { PNG } from 'pngjs';
import { blank, getPixel, readPng, setPixel, type Rgba } from '../../../fixtures/synthetic';

const normalFixturesDir = path.resolve(__dirname, '../../../fixtures/normals');
const demoDir = path.resolve(__dirname, '../../../../public/demo');

/** Standard GPU unsigned-normalized normal decode: [0..255] -> [-1..+1]. */
function gpuDecode(r: number, g: number, b: number): { x: number; y: number; z: number; length: number } {
  const x = (2 * r) / 255 - 1;
  const y = (2 * g) / 255 - 1;
  const z = (2 * b) / 255 - 1;
  return { x, y, z, length: Math.sqrt(x * x + y * y + z * z) };
}

interface Nb3FixtureCase {
  label: string;
  x: number;
  y: number;
  rawNormal: Rgba;
  sprite: Rgba;
  expectedRgb?: readonly [number, number, number];
}

/**
 * Small 4x4 RGBA fixture covering every documented NB3 camera-space reference color,
 * deliberately non-unit / zero / negative-Z vectors, semi-transparent foreground pixels,
 * and zero-alpha background pixels carrying non-neutral RGB in the raw normal map.
 */
function buildNb3ReferenceFixture(): {
  rawNormal: RgbaImage;
  sprite: RgbaImage;
  cases: Nb3FixtureCase[];
} {
  const rawNormal = blank(4, 4);
  const sprite = blank(4, 4);
  const cases: Nb3FixtureCase[] = [
    // Row 0: cardinal documented NB3 camera-space reference colors
    { label: 'camera (+Z)', x: 0, y: 0, rawNormal: [128, 128, 255, 255], sprite: [200, 120, 80, 255], expectedRgb: [128, 128, 255] },
    { label: 'up (+Y)', x: 1, y: 0, rawNormal: [128, 255, 128, 255], sprite: [200, 120, 80, 255], expectedRgb: [128, 255, 128] },
    { label: 'down (-Y)', x: 2, y: 0, rawNormal: [128, 0, 128, 255], sprite: [200, 120, 80, 255], expectedRgb: [128, 0, 128] },
    { label: 'right (+X in NB3 teal)', x: 3, y: 0, rawNormal: [0, 128, 128, 255], sprite: [200, 120, 80, 255], expectedRgb: [255, 128, 128] },
    // Row 1: left + documented 45-degree tilted camera-space reference colors
    { label: 'left (-X in NB3 red)', x: 0, y: 1, rawNormal: [255, 128, 128, 255], sprite: [200, 120, 80, 255], expectedRgb: [0, 128, 128] },
    { label: 'tilted up+cam', x: 1, y: 1, rawNormal: [128, 218, 218, 255], sprite: [180, 180, 180, 255], expectedRgb: [128, 218, 218] },
    { label: 'tilted left+cam', x: 2, y: 1, rawNormal: [218, 128, 218, 255], sprite: [180, 180, 180, 255], expectedRgb: [37, 128, 218] },
    { label: 'tilted right+cam', x: 3, y: 1, rawNormal: [37, 128, 218, 255], sprite: [180, 180, 180, 255], expectedRgb: [218, 128, 218] },
    // Row 2: deliberately non-unit, zero, and negative-Z vectors
    { label: 'non-unit weak vector', x: 0, y: 2, rawNormal: [160, 140, 150, 255], sprite: [90, 90, 90, 255] },
    { label: 'non-unit saturated vector', x: 1, y: 2, rawNormal: [255, 255, 255, 255], sprite: [90, 90, 90, 255] },
    { label: 'degenerate zero vector', x: 2, y: 2, rawNormal: [128, 128, 128, 255], sprite: [90, 90, 90, 255], expectedRgb: [128, 128, 255] },
    { label: 'negative-Z diagonal', x: 3, y: 2, rawNormal: [0, 255, 10, 255], sprite: [90, 90, 90, 255] },
    // Row 3: semi-transparent foreground & zero-alpha background with noisy raw RGB
    { label: 'semi-transparent right (a=128)', x: 0, y: 3, rawNormal: [0, 128, 128, 255], sprite: [40, 200, 120, 128], expectedRgb: [255, 128, 128] },
    { label: 'faint fringe up (a=10)', x: 1, y: 3, rawNormal: [128, 255, 128, 255], sprite: [40, 200, 120, 10], expectedRgb: [128, 255, 128] },
    { label: 'transparent bg with red raw', x: 2, y: 3, rawNormal: [255, 20, 10, 255], sprite: [255, 255, 255, 0], expectedRgb: [128, 128, 255] },
    { label: 'transparent bg with green raw', x: 3, y: 3, rawNormal: [15, 240, 30, 200], sprite: [0, 0, 0, 0], expectedRgb: [128, 128, 255] },
  ];

  for (const c of cases) {
    setPixel(rawNormal, c.x, c.y, c.rawNormal);
    setPixel(sprite, c.x, c.y, c.sprite);
  }
  return { rawNormal, sprite, cases };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('VAL-RELIGHT-001: Nano Banana normal conversion', () => {
  it('matches every documented camera-space reference color, renormalizes with Z>=0, and masks by sprite alpha', () => {
    const fetchSpy = vi.fn(() => Promise.reject(new Error('network must not be called')));
    vi.stubGlobal('fetch', fetchSpy);

    const { rawNormal, sprite, cases } = buildNb3ReferenceFixture();
    const rawSnapshot = new Uint8ClampedArray(rawNormal.data);
    const spriteSnapshot = new Uint8ClampedArray(sprite.data);

    const converted = convertNanoBananaNormal(rawNormal, sprite);
    expect([converted.width, converted.height]).toEqual([4, 4]);
    expect(NEUTRAL_NORMAL_RGB).toEqual([128, 128, 255]);

    for (const c of cases) {
      const actual = getPixel(converted, c.x, c.y);
      const expectedAlpha = c.sprite[3];
      expect(actual[3], `${c.label}: alpha`).toBe(expectedAlpha);

      if (expectedAlpha === 0) {
        expect(actual, `${c.label}: neutral transparent background`).toEqual([128, 128, 255, 0]);
      } else {
        if (c.expectedRgb) {
          expect(actual.slice(0, 3), `${c.label}: expected RGB`).toEqual([...c.expectedRgb]);
        }
        const vec = gpuDecode(actual[0], actual[1], actual[2]);
        expect(Math.abs(vec.length - 1), `${c.label}: unit length (${vec.length})`).toBeLessThanOrEqual(0.01);
        expect(vec.z, `${c.label}: nonnegative Z`).toBeGreaterThanOrEqual(0);
        expect(actual[2], `${c.label}: B>=128 for Z>=0`).toBeGreaterThanOrEqual(128);
      }
    }

    // Specific non-unit and negative-Z checks: red was inverted (160 > 128 -> nx < 0; 0 -> nx > 0).
    const weak = getPixel(converted, 0, 2);
    expect(gpuDecode(weak[0], weak[1], weak[2]).x).toBeLessThan(-0.5);
    const negZDiag = getPixel(converted, 3, 2);
    expect(negZDiag).toEqual([218, 218, 128, 255]);

    // Pure negative-Z vector (128, 128, 0) clamps Z to 0 -> degenerate zero -> neutral camera-facing (128, 128, 255).
    const negZRaw = blank(2, 1);
    const negZSprite = blank(2, 1);
    setPixel(negZRaw, 0, 0, [128, 128, 0, 255]);
    setPixel(negZSprite, 0, 0, [255, 255, 255, 255]);
    setPixel(negZRaw, 1, 0, [0, 128, 128, 255]);
    setPixel(negZSprite, 1, 0, [255, 255, 255, 1]);
    const negZOut = convertNanoBananaNormal(negZRaw, negZSprite);
    expect(getPixel(negZOut, 0, 0)).toEqual([128, 128, 255, 255]);
    expect(getPixel(negZOut, 1, 0)).toEqual([255, 128, 128, 1]);

    // Pure function: inputs were not mutated, zero network calls.
    expect(Buffer.from(rawNormal.data).equals(Buffer.from(rawSnapshot))).toBe(true);
    expect(Buffer.from(sprite.data).equals(Buffer.from(spriteSnapshot))).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('rejects size mismatch by default and supports explicit allowResize', () => {
    const raw = blank(8, 8);
    for (let y = 0; y < 8; y += 1) {
      for (let x = 0; x < 8; x += 1) setPixel(raw, x, y, [0, 128, 128, 255]);
    }
    const sprite = blank(4, 4);
    setPixel(sprite, 1, 1, [255, 255, 255, 200]);

    expect(() => convertNanoBananaNormal(raw, sprite)).toThrow(RangeError);

    const resized = convertNanoBananaNormal(raw, sprite, { allowResize: true });
    expect([resized.width, resized.height]).toEqual([4, 4]);
    expect(getPixel(resized, 1, 1)).toEqual([255, 128, 128, 200]);
    expect(getPixel(resized, 0, 0)).toEqual([128, 128, 255, 0]);
  });

  it('converts public/demo/fox-normal.png masked by fox-anchor.png cleanly', () => {
    const anchor = readPng(path.join(demoDir, 'fox-anchor.png'));
    const rawNormal = readPng(path.join(demoDir, 'fox-normal.png'));
    const converted = convertNanoBananaNormal(rawNormal, anchor);

    expect([converted.width, converted.height]).toEqual([anchor.width, anchor.height]);

    let zeroAlphaCount = 0;
    let foregroundCount = 0;
    let alphaMismatches = 0;
    let bgMismatches = 0;
    let negZCount = 0;
    let maxLenErr = 0;
    let minX = anchor.width;
    let maxX = -1;

    for (let y = 0; y < anchor.height; y += 1) {
      for (let x = 0; x < anchor.width; x += 1) {
        const i = (y * anchor.width + x) * 4;
        const a = anchor.data[i + 3]!;
        if (converted.data[i + 3] !== a) alphaMismatches += 1;
        if (a === 0) {
          zeroAlphaCount += 1;
          if (converted.data[i] !== 128 || converted.data[i + 1] !== 128 || converted.data[i + 2] !== 255) {
            bgMismatches += 1;
          }
        } else {
          foregroundCount += 1;
          const r = converted.data[i]!;
          const g = converted.data[i + 1]!;
          const b = converted.data[i + 2]!;
          if (b < 128) negZCount += 1;
          const vec = gpuDecode(r, g, b);
          const err = Math.abs(vec.length - 1);
          if (err > maxLenErr) maxLenErr = err;
          if (a >= 16) {
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
          }
        }
      }
    }

    expect({ alphaMismatches, bgMismatches, negZCount }).toEqual({ alphaMismatches: 0, bgMismatches: 0, negZCount: 0 });
    expect(zeroAlphaCount).toBeGreaterThan(300_000);
    expect(foregroundCount).toBeGreaterThan(150_000);
    expect(maxLenErr).toBeLessThanOrEqual(0.01);

    // Raw fox-normal paints left-facing surfaces red (>180); after conversion, left silhouette has R < 100.
    let rawLeftSum = 0;
    let convLeftSum = 0;
    let leftN = 0;
    let convRightSum = 0;
    let rightN = 0;
    for (let y = 0; y < anchor.height; y += 1) {
      for (let x = 0; x < anchor.width; x += 1) {
        const i = (y * anchor.width + x) * 4;
        if (anchor.data[i + 3]! < 128) continue;
        if (x < minX + 40) {
          rawLeftSum += rawNormal.data[i]!;
          convLeftSum += converted.data[i]!;
          leftN += 1;
        } else if (x > maxX - 40) {
          convRightSum += converted.data[i]!;
          rightN += 1;
        }
      }
    }
    expect(rawLeftSum / leftN).toBeGreaterThan(180);
    expect(convLeftSum / leftN).toBeLessThan(80);
    expect(convRightSum / rightN).toBeGreaterThan(128);
  });
});

describe('VAL-RELIGHT-002: Flip-green changes only the green channel', () => {
  it('preserves G in OpenGL/Y+ default and sets G\' = 255 - G for every pixel with flipGreen enabled', () => {
    const { rawNormal, sprite, cases } = buildNb3ReferenceFixture();
    const defaultOut = convertNanoBananaNormal(rawNormal, sprite);
    const explicitOpenGl = convertNanoBananaNormal(rawNormal, sprite, { flipGreen: false });
    const flippedOut = convertNanoBananaNormal(rawNormal, sprite, { flipGreen: true });

    expect(Buffer.from(defaultOut.data).equals(Buffer.from(explicitOpenGl.data))).toBe(true);

    // Default preserves G on reference colors.
    expect(getPixel(defaultOut, 1, 0)[1]).toBe(255); // up
    expect(getPixel(defaultOut, 2, 0)[1]).toBe(0); // down
    expect(getPixel(defaultOut, 1, 1)[1]).toBe(218); // tilted up+cam

    let rChanged = 0;
    let greenChangedCount = 0;
    let bChanged = 0;
    let aChanged = 0;
    for (const c of cases) {
      const def = getPixel(defaultOut, c.x, c.y);
      const flp = getPixel(flippedOut, c.x, c.y);
      expect(flp[0], `${c.label}: R unchanged`).toBe(def[0]);
      expect(flp[1], `${c.label}: G' = 255 - G`).toBe(255 - def[1]);
      expect(flp[2], `${c.label}: B unchanged`).toBe(def[2]);
      expect(flp[3], `${c.label}: A unchanged`).toBe(def[3]);
      if (flp[0] !== def[0]) rChanged += 1;
      if (flp[1] !== def[1]) greenChangedCount += 1;
      if (flp[2] !== def[2]) bChanged += 1;
      if (flp[3] !== def[3]) aChanged += 1;
      if (c.sprite[3] > 0) {
        const vec = gpuDecode(flp[0], flp[1], flp[2]);
        expect(Math.abs(vec.length - 1), `${c.label}: flipped unit length`).toBeLessThanOrEqual(0.01);
        expect(vec.z, `${c.label}: flipped nonnegative Z`).toBeGreaterThanOrEqual(0);
      }
    }
    expect({ rChanged, greenChangedCount, bChanged, aChanged }).toEqual({
      rChanged: 0,
      greenChangedCount: cases.length,
      bChanged: 0,
      aChanged: 0,
    });

    // Red inversion and background masking remain intact under flipGreen.
    expect(getPixel(flippedOut, 3, 0)).toEqual([255, 127, 128, 255]); // right
    expect(getPixel(flippedOut, 0, 1)).toEqual([0, 127, 128, 255]); // left
    expect(getPixel(flippedOut, 1, 0)).toEqual([128, 0, 128, 255]); // up -> down green
    expect(getPixel(flippedOut, 2, 0)).toEqual([128, 255, 128, 255]); // down -> up green
    expect(getPixel(flippedOut, 2, 3)).toEqual([128, 127, 255, 0]); // masked background
    expect(getPixel(flippedOut, 3, 3)).toEqual([128, 127, 255, 0]); // masked background
  });

  it('flipNormalGreen standalone helper matches flipGreen option, is pure, and is an involution', () => {
    const { rawNormal, sprite } = buildNb3ReferenceFixture();
    const def = convertNanoBananaNormal(rawNormal, sprite);
    const snapshot = new Uint8ClampedArray(def.data);
    const flipped = flipNormalGreen(def);
    const viaOption = convertNanoBananaNormal(rawNormal, sprite, { flipGreen: true });

    expect(Buffer.from(flipped.data).equals(Buffer.from(viaOption.data))).toBe(true);
    expect(Buffer.from(def.data).equals(Buffer.from(snapshot))).toBe(true);
    expect(Buffer.from(flipNormalGreen(flipped).data).equals(Buffer.from(def.data))).toBe(true);
  });

  it('inflateNormalMap flipGreen option changes only G (G\' = 255 - G)', () => {
    const sprite = readPng(path.join(normalFixturesDir, 'asymmetric-sprite.png'));
    const def = inflateNormalMap(sprite);
    const flp = inflateNormalMap(sprite, { flipGreen: true });
    for (let i = 0; i < def.data.length; i += 4) {
      expect(flp.data[i]).toBe(def.data[i]);
      expect(flp.data[i + 1]).toBe(255 - def.data[i + 1]!);
      expect(flp.data[i + 2]).toBe(def.data[i + 2]);
      expect(flp.data[i + 3]).toBe(def.data[i + 3]);
    }
  });
});

describe('VAL-RELIGHT-003: Deterministic silhouette inflation fallback and golden map', () => {
  it('committed asymmetric-sprite.png matches its deterministic builder and has asymmetry, nonuniform luminance, and hidden bg RGB', () => {
    const committed = readPng(path.join(normalFixturesDir, 'asymmetric-sprite.png'));
    const built = buildAsymmetricSprite();
    expect([committed.width, committed.height]).toEqual([built.width, built.height]);
    expect(Buffer.from(committed.data).equals(Buffer.from(built.data))).toBe(true);

    // Confirm asymmetry of alpha silhouette (left-right mirror differs).
    let asymCount = 0;
    let hiddenBgRgb = 0;
    let partialAlpha = 0;
    let minLuma = 1;
    let maxLuma = 0;
    for (let y = 0; y < committed.height; y += 1) {
      for (let x = 0; x < committed.width; x += 1) {
        const [r, g, b, a] = getPixel(committed, x, y);
        const [, , , ma] = getPixel(committed, committed.width - 1 - x, y);
        if ((a >= 16) !== (ma >= 16)) asymCount += 1;
        if (a === 0 && (r !== 0 || g !== 0 || b !== 0)) hiddenBgRgb += 1;
        if (a > 0 && a < 255) partialAlpha += 1;
        if (a >= 128) {
          const l = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
          if (l < minLuma) minLuma = l;
          if (l > maxLuma) maxLuma = l;
        }
      }
    }
    expect(asymCount).toBeGreaterThan(200);
    expect(hiddenBgRgb).toBeGreaterThan(100);
    expect(partialAlpha).toBeGreaterThan(50);
    expect(maxLuma - minLuma).toBeGreaterThan(0.5);
  });

  it('matches the checked-in golden RGBA map pixel-for-pixel, is byte-identical across runs, and makes zero network calls', () => {
    const fetchSpy = vi.fn(() => Promise.reject(new Error('network must not be called')));
    vi.stubGlobal('fetch', fetchSpy);

    const sprite = readPng(path.join(normalFixturesDir, 'asymmetric-sprite.png'));
    const golden = readPng(path.join(normalFixturesDir, 'asymmetric-sprite-golden-normal.png'));

    const run1 = inflateNormalMap(sprite);
    const run2 = inflateNormalMap(sprite);

    expect(DEFAULT_INFLATE_OPTIONS).toMatchObject({ luminanceWeight: 0.25, strength: 1.0, flipGreen: false });
    expect(Buffer.from(run1.data).equals(Buffer.from(run2.data))).toBe(true);
    expect([run1.width, run1.height]).toEqual([golden.width, golden.height]);
    expect(Buffer.from(run1.data).equals(Buffer.from(golden.data))).toBe(true);

    // Cross-check against independent brute-force oracle and fast-png -> pngjs round-trip.
    const oracle = referenceInflateNormalMap(sprite);
    expect(Buffer.from(run1.data).equals(Buffer.from(oracle.data))).toBe(true);
    const roundTripped = PNG.sync.read(Buffer.from(encodePng(run1)));
    expect(Buffer.from(roundTripped.data).equals(Buffer.from(golden.data))).toBe(true);

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('satisfies unit length, neutral-background/alpha rules, non-flat normals on all silhouette sides, and luminance detail blend', () => {
    const sprite = readPng(path.join(normalFixturesDir, 'asymmetric-sprite.png'));
    const normal = inflateNormalMap(sprite);

    let transparentCount = 0;
    let foregroundCount = 0;
    let maxLenErr = 0;
    let minX = sprite.width;
    let maxX = -1;
    let minY = sprite.height;
    let maxY = -1;

    for (let y = 0; y < sprite.height; y += 1) {
      for (let x = 0; x < sprite.width; x += 1) {
        const srcA = getPixel(sprite, x, y)[3];
        const [r, g, b, a] = getPixel(normal, x, y);
        expect(a).toBe(srcA);
        if (srcA === 0) {
          transparentCount += 1;
          expect([r, g, b, a]).toEqual([128, 128, 255, 0]);
        } else {
          foregroundCount += 1;
          const vec = gpuDecode(r, g, b);
          const err = Math.abs(vec.length - 1);
          if (err > maxLenErr) maxLenErr = err;
          expect(vec.z).toBeGreaterThanOrEqual(0);
          if (srcA >= 16) {
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }
    }

    expect(transparentCount).toBeGreaterThan(2000);
    expect(foregroundCount).toBeGreaterThan(1000);
    expect(maxLenErr).toBeLessThanOrEqual(0.01);

    // Non-flat normals on both left and right (and top and bottom) silhouette sides.
    let leftSideNxSum = 0;
    let leftSideN = 0;
    let rightSideNxSum = 0;
    let rightSideN = 0;
    let topSideNySum = 0;
    let topSideN = 0;
    let bottomSideNySum = 0;
    let bottomSideN = 0;

    for (let y = 0; y < sprite.height; y += 1) {
      for (let x = 0; x < sprite.width; x += 1) {
        if (getPixel(sprite, x, y)[3] < 128) continue;
        const [r, g, b] = getPixel(normal, x, y);
        const vec = gpuDecode(r, g, b);
        if (x <= minX + 4) {
          leftSideNxSum += vec.x;
          leftSideN += 1;
        }
        if (x >= maxX - 4) {
          rightSideNxSum += vec.x;
          rightSideN += 1;
        }
        if (y <= minY + 4) {
          topSideNySum += vec.y;
          topSideN += 1;
        }
        if (y >= maxY - 4) {
          bottomSideNySum += vec.y;
          bottomSideN += 1;
        }
      }
    }

    expect(leftSideN).toBeGreaterThan(10);
    expect(rightSideN).toBeGreaterThan(10);
    expect(leftSideNxSum / leftSideN).toBeLessThan(-0.25);
    expect(rightSideNxSum / rightSideN).toBeGreaterThan(0.25);
    expect(topSideNySum / topSideN).toBeGreaterThan(0.25);
    expect(bottomSideNySum / bottomSideN).toBeLessThan(-0.25);

    // Output normal map itself is asymmetric (mirroring horizontally differs from original).
    let asymNormalPixels = 0;
    for (let y = 0; y < normal.height; y += 1) {
      for (let x = 0; x < normal.width; x += 1) {
        const a = getPixel(normal, x, y);
        const m = getPixel(normal, normal.width - 1 - x, y);
        if (a[0] !== 255 - m[0] || a[1] !== m[1] || a[2] !== m[2] || a[3] !== m[3]) {
          asymNormalPixels += 1;
        }
      }
    }
    expect(asymNormalPixels).toBeGreaterThan(200);

    // Custom bevelRadius caps the bevel depth to a flat plateau in the deep interior while keeping edge normals.
    const smallBevel = inflateNormalMap(sprite, { bevelRadius: 5, luminanceWeight: 0 });
    const deepCenter = getPixel(smallBevel, 26, 35);
    expect(deepCenter).toEqual([128, 128, 255, 255]);
    const spriteSnapshot = new Uint8ClampedArray(sprite.data);
    inflateNormalMap(sprite);
    expect(Buffer.from(sprite.data).equals(Buffer.from(spriteSnapshot))).toBe(true);

    // Luminance height blend actively modulates interior normals (differs from pure silhouette inflation).
    const pureInflation = inflateNormalMap(sprite, { luminanceWeight: 0 });
    let diffPixels = 0;
    for (let i = 0; i < normal.data.length; i += 4) {
      if (sprite.data[i + 3]! < 128) continue;
      if (normal.data[i] !== pureInflation.data[i] || normal.data[i + 1] !== pureInflation.data[i + 1]) {
        diffPixels += 1;
      }
    }
    expect(diffPixels).toBeGreaterThan(100);

    // Hidden RGB in transparent pixels never affects any output pixel.
    const cleanBg: RgbaImage = {
      width: sprite.width,
      height: sprite.height,
      data: new Uint8ClampedArray(sprite.data),
    };
    for (let i = 0; i < cleanBg.data.length; i += 4) {
      if (cleanBg.data[i + 3] === 0) {
        cleanBg.data[i] = 0;
        cleanBg.data[i + 1] = 0;
        cleanBg.data[i + 2] = 0;
      }
    }
    expect(Buffer.from(inflateNormalMap(cleanBg).data).equals(Buffer.from(normal.data))).toBe(true);
  });

  it('exact Euclidean distance transform matches brute-force Euclidean distance and handles edge cases', () => {
    const sprite = buildAsymmetricSprite();
    const mask = new Uint8Array(sprite.width * sprite.height);
    for (let i = 0; i < mask.length; i += 1) mask[i] = sprite.data[i * 4 + 3]! >= 16 ? 1 : 0;

    const fast = euclideanDistanceTransform(mask, sprite.width, sprite.height);
    // Independent brute-force check on sampled rows/cols across the 64x64 mask.
    const w = sprite.width;
    const h = sprite.height;
    for (let y = 0; y < h; y += 3) {
      for (let x = 0; x < w; x += 3) {
        if (mask[y * w + x] === 0) {
          expect(fast[y * w + x]).toBe(0);
          continue;
        }
        let best = Math.min((x + 1) ** 2, (w - x) ** 2, (y + 1) ** 2, (h - y) ** 2);
        for (let by = 0; by < h; by += 1) {
          for (let bx = 0; bx < w; bx += 1) {
            if (mask[by * w + bx] !== 0) continue;
            const d2 = (x - bx) * (x - bx) + (y - by) * (y - by);
            if (d2 < best) best = d2;
          }
        }
        expect(fast[y * w + x]).toBe(Math.sqrt(best));
      }
    }

    // Edge cases: empty image, 1x1 opaque image, invalid options.
    const emptyOut = inflateNormalMap(blank(8, 8));
    for (let i = 0; i < emptyOut.data.length; i += 4) {
      expect([emptyOut.data[i], emptyOut.data[i + 1], emptyOut.data[i + 2], emptyOut.data[i + 3]]).toEqual([128, 128, 255, 0]);
    }
    const onePx = blank(1, 1);
    setPixel(onePx, 0, 0, [100, 150, 200, 255]);
    expect(getPixel(inflateNormalMap(onePx), 0, 0)).toEqual([128, 128, 255, 255]);

    expect(() => inflateNormalMap(onePx, { luminanceWeight: -0.1 })).toThrow(RangeError);
    expect(() => inflateNormalMap(onePx, { luminanceWeight: 1.5 })).toThrow(RangeError);
    expect(() => inflateNormalMap(onePx, { strength: -1 })).toThrow(RangeError);
    expect(() => inflateNormalMap(onePx, { bevelRadius: 0 })).toThrow(RangeError);
  });

  it('inflates public/demo/fox-anchor.png deterministically with unit normals and non-flat silhouette sides', () => {
    const fetchSpy = vi.fn(() => Promise.reject(new Error('network must not be called')));
    vi.stubGlobal('fetch', fetchSpy);

    const anchor = readPng(path.join(demoDir, 'fox-anchor.png'));
    const run1 = inflateNormalMap(anchor);
    const run2 = inflateNormalMap(anchor);
    expect(Buffer.from(run1.data).equals(Buffer.from(run2.data))).toBe(true);

    let alphaMismatches = 0;
    let bgMismatches = 0;
    let negZCount = 0;
    let maxLenErr = 0;
    let minX = anchor.width;
    let maxX = -1;
    for (let y = 0; y < anchor.height; y += 1) {
      for (let x = 0; x < anchor.width; x += 1) {
        const i = (y * anchor.width + x) * 4;
        const a = anchor.data[i + 3]!;
        if (run1.data[i + 3] !== a) alphaMismatches += 1;
        if (a === 0) {
          if (run1.data[i] !== 128 || run1.data[i + 1] !== 128 || run1.data[i + 2] !== 255) {
            bgMismatches += 1;
          }
        } else {
          const vec = gpuDecode(run1.data[i]!, run1.data[i + 1]!, run1.data[i + 2]!);
          const err = Math.abs(vec.length - 1);
          if (err > maxLenErr) maxLenErr = err;
          if (vec.z < 0) negZCount += 1;
          if (a >= 16) {
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
          }
        }
      }
    }
    expect({ alphaMismatches, bgMismatches, negZCount }).toEqual({ alphaMismatches: 0, bgMismatches: 0, negZCount: 0 });
    expect(maxLenErr).toBeLessThanOrEqual(0.01);

    let leftNx = 0;
    let leftN = 0;
    let rightNx = 0;
    let rightN = 0;
    for (let y = 0; y < anchor.height; y += 1) {
      for (let x = 0; x < anchor.width; x += 1) {
        const i = (y * anchor.width + x) * 4;
        if (anchor.data[i + 3]! < 128) continue;
        const vec = gpuDecode(run1.data[i]!, run1.data[i + 1]!, run1.data[i + 2]!);
        if (x < minX + 35) {
          leftNx += vec.x;
          leftN += 1;
        } else if (x > maxX - 35) {
          rightNx += vec.x;
          rightN += 1;
        }
      }
    }
    expect(leftNx / leftN).toBeLessThan(-0.15);
    expect(rightNx / rightN).toBeGreaterThan(0.15);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
