import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { RgbaImage } from '../../../../src/shared/image/rgba';
import {
  decodeDepthMap,
  DEFAULT_DEPTH_BAND_OPTIONS,
  splitDepthBands,
  type DepthMap,
} from '../../../../src/shared/pipeline/depth';
import { blank, fillRect, readPng, setPixel, type Rgba } from '../../../fixtures/synthetic';

const repoRoot = path.resolve(__dirname, '../../../..');
const stageSets = JSON.parse(fs.readFileSync(path.join(repoRoot, 'public/sets/manifest.json'), 'utf8')).sets as Array<{
  id: string;
  depthMode: string;
  zMin: number;
  zMax: number;
}>;

/** One unit in the last place of a float32 around `x`. */
function ulpOf(x: number): number {
  const exponent = Math.floor(Math.log2(Math.abs(Math.fround(x)) || 1));
  return Math.pow(2, exponent - 23);
}

function solid(width: number, height: number, color: Rgba): RgbaImage {
  const image = blank(width, height);
  fillRect(image, 0, 0, width, height, color);
  return image;
}

/** The VAL-PARA-002 fixture: three hard depth regions plus a near island inside the far one. */
function bandedFixture(): { color: RgbaImage; depth: RgbaImage; grayScale: { mode: 'gray8'; zMin: number; zMax: number } } {
  const width = 64;
  const height = 48;
  const color = blank(width, height);
  const depth = blank(width, height);
  const regions: Array<{ from: number; to: number; gray: number; rgb: Rgba }> = [
    { from: 0, to: 20, gray: 26, rgb: [200, 40, 40, 255] }, // z = 26/255 ~ 0.102 (near)
    { from: 20, to: 40, gray: 128, rgb: [40, 200, 40, 255] }, // z = 128/255 ~ 0.502 (middle)
    { from: 40, to: 64, gray: 230, rgb: [40, 40, 220, 255] }, // z = 230/255 ~ 0.902 (far)
  ];
  for (const region of regions) {
    fillRect(color, region.from, 0, region.to - region.from, height, region.rgb);
    fillRect(depth, region.from, 0, region.to - region.from, height, [region.gray, region.gray, region.gray, 255]);
  }
  // A near island inside the far region, so one boundary is not axis-aligned.
  fillRect(color, 48, 8, 6, 4, regions[0]!.rgb);
  fillRect(depth, 48, 8, 6, 4, [26, 26, 26, 255]);
  return { color, depth, grayScale: { mode: 'gray8', zMin: 0, zMax: 1 } };
}

/** Hard band membership of one z value, shared by every oracle below. */
function bandOf(z: number, zNear: number, zFar: number, bands: number): number {
  const step = (zFar - zNear) / bands;
  const band = step > 0 ? Math.floor((z - zNear) / step) : 0;
  return Math.min(bands - 1, Math.max(0, band));
}

/**
 * Independent oracle for the whole band split: hard membership from the z values directly, then a
 * brute-force Euclidean distance to the nearest pixel of another band. No code is shared with the
 * implementation, not even the distance transform.
 */
function oracleLayers(
  depth: DepthMap,
  options: { bands: number; feather: number; zNear?: number; zFar?: number },
): { zNear: number; zFar: number; coverage: number; alpha: Uint8Array }[] {
  const { width, height, values } = depth;
  const count = width * height;
  const lo = options.zNear ?? depth.min;
  const hi = options.zFar ?? depth.max;
  const hard = new Int8Array(count);
  for (let i = 0; i < count; i += 1) hard[i] = bandOf(values[i]!, lo, hi, options.bands);
  const layers: { zNear: number; zFar: number; coverage: number; alpha: Uint8Array }[] = [];
  const step = hi > lo ? (hi - lo) / options.bands : 0;
  for (let b = 0; b < options.bands; b += 1) {
    const alpha = new Uint8Array(count);
    let inside = 0;
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const i = y * width + x;
        if (hard[i] !== b) continue;
        inside += 1;
        if (options.feather <= 0) {
          alpha[i] = 255;
          continue;
        }
        let best = Infinity;
        for (let dy = -options.feather; dy <= options.feather && best > 1; dy += 1) {
          const ny = y + dy;
          if (ny < 0 || ny >= height) continue;
          for (let dx = -options.feather; dx <= options.feather; dx += 1) {
            const nx = x + dx;
            if (nx < 0 || nx >= width) continue;
            if (hard[ny * width + nx] === b) continue;
            const d = Math.sqrt(dx * dx + dy * dy);
            if (d < best) best = d;
          }
        }
        alpha[i] = Math.min(255, Math.round((255 * best) / options.feather));
      }
    }
    layers.push({
      zNear: step > 0 ? lo + b * step : lo,
      zFar: step > 0 ? lo + (b + 1) * step : hi,
      coverage: inside / count,
      alpha,
    });
  }
  return layers;
}

describe('depth decoding (rgb24 against the stage manifest scale)', () => {
  const triplets: Array<{ name: string; rgb: [number, number, number] }> = [
    { name: '0x000000', rgb: [0, 0, 0] },
    { name: '0xFFFFFF', rgb: [255, 255, 255] },
    { name: '0x800000', rgb: [128, 0, 0] },
  ];

  it.each(stageSets.map((set) => [set.id, set] as const))(
    '%s decodes the three reference triplets on its own manifest scale',
    (_id, set) => {
      expect(set.depthMode).toBe('rgb24');
      const image = blank(3, 1);
      triplets.forEach((t, i) => setPixel(image, i, 0, [...t.rgb, 255] as [number, number, number, number]));
      const map = decodeDepthMap(image, { mode: 'rgb24', zMin: set.zMin, zMax: set.zMax });
      expect(map.values).toBeInstanceOf(Float32Array);
      expect(map.values).toHaveLength(3);
      const [black, white, mid] = [map.values[0]!, map.values[1]!, map.values[2]!];
      const midpoint = (set.zMin + set.zMax) / 2;
      // z = zMin + (q / 0xFFFFFF) * (zMax - zMin); each tolerance is one float32 ULP.
      expect(Math.abs(black - set.zMin)).toBeLessThanOrEqual(ulpOf(set.zMin));
      expect(Math.abs(white - set.zMax)).toBeLessThanOrEqual(ulpOf(set.zMax));
      expect(Math.abs(mid - midpoint)).toBeLessThanOrEqual(ulpOf(midpoint));
      for (const z of [black, white, mid]) expect(Number.isFinite(z)).toBe(true);
      console.log(
        `[depth ${set.id}] 0x000000 -> ${black} (zMin ${set.zMin}), 0xFFFFFF -> ${white} (zMax ${set.zMax}), ` +
          `0x800000 -> ${mid} (midpoint ${midpoint} +/- 1 ulp)`,
      );
    },
  );

  it('every pixel matches an independent per-pixel oracle, stays finite and inside the scale', () => {
    const width = 7;
    const height = 5;
    const image = blank(width, height);
    let seed = 1;
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        seed = (seed * 1103515245 + 12345) & 0xffffff;
        setPixel(image, x, y, [(seed >> 16) & 255, (seed >> 8) & 255, seed & 255, 255]);
      }
    }
    const scale = { mode: 'rgb24' as const, zMin: 1.8, zMax: 11.5 };
    const map = decodeDepthMap(image, scale);
    expect(map.width).toBe(width);
    expect(map.height).toBe(height);
    expect(map.values).toHaveLength(width * height);
    const want = new Float32Array(width * height);
    for (let i = 0; i < width * height; i += 1) {
      const q = (image.data[i * 4]! << 16) | (image.data[i * 4 + 1]! << 8) | image.data[i * 4 + 2]!;
      want[i] = scale.zMin + (q / 16777215) * (scale.zMax - scale.zMin);
    }
    expect([...map.values]).toEqual([...want]);
    for (const z of map.values) {
      expect(Number.isFinite(z)).toBe(true);
      expect(z).toBeGreaterThanOrEqual(scale.zMin);
      expect(z).toBeLessThanOrEqual(scale.zMax);
    }
  });

  it('rejects RGBA buffers whose length does not match width x height instead of reading out of bounds', () => {
    const tooLong: RgbaImage = { width: 5, height: 2, data: new Uint8ClampedArray(48) };
    const tooShort: RgbaImage = { width: 4, height: 4, data: new Uint8ClampedArray(60) };
    for (const broken of [tooLong, tooShort]) {
      expect(() => decodeDepthMap(broken, { mode: 'rgb24', zMin: 0, zMax: 1 })).toThrow(RangeError);
      expect(() => decodeDepthMap(broken, { mode: 'gray8', zMin: 0, zMax: 1 })).toThrow(RangeError);
    }
  });

  it('rejects a broken scale (non-finite or inverted) and an unknown mode', () => {
    const image = blank(2, 2);
    expect(() => decodeDepthMap(image, { mode: 'rgb24', zMin: 2, zMax: 2 })).toThrow(RangeError);
    expect(() => decodeDepthMap(image, { mode: 'rgb24', zMin: 3, zMax: 1 })).toThrow(RangeError);
    expect(() => decodeDepthMap(image, { mode: 'rgb24', zMin: Number.NaN, zMax: 1 })).toThrow(RangeError);
    expect(() => decodeDepthMap(image, { mode: 'rgb24', zMin: 0, zMax: Infinity })).toThrow(RangeError);
    expect(() => decodeDepthMap(image, { mode: 'rainbow', zMin: 0, zMax: 1 } as never)).toThrow(RangeError);
  });
});

describe('depth decoding (gray8, the meadow sample scale)', () => {
  it('decodes 0 to zMin, 255 to zMax and 128 to half the span, reading the red channel only', () => {
    const image = blank(4, 1);
    setPixel(image, 0, 0, [0, 0, 0, 255]);
    setPixel(image, 1, 0, [255, 255, 255, 255]);
    setPixel(image, 2, 0, [128, 12, 240, 255]); // gray8 reads R and ignores G and B
    setPixel(image, 3, 0, [200, 0, 0, 255]); // not a luminance decode: R alone decides
    const map = decodeDepthMap(image, { mode: 'gray8', zMin: 2, zMax: 6 });
    expect([...map.values]).toEqual([2, 6, Math.fround(2 + (128 / 255) * 4), Math.fround(2 + (200 / 255) * 4)]);
  });

  it('every pixel matches an independent per-pixel oracle on the meadow 0..1 scale', () => {
    const { depth } = bandedFixture();
    const map = decodeDepthMap(depth, { mode: 'gray8', zMin: 0, zMax: 1 });
    const want = new Float32Array(depth.width * depth.height);
    for (let i = 0; i < want.length; i += 1) want[i] = 0 + (depth.data[i * 4]! / 255) * 1;
    expect([...map.values]).toEqual([...want]);
  });
});

describe('real stage and demo fixtures decode on their manifest scale', () => {
  it.each(stageSets.map((set) => [set.id, set] as const))('%s depth.png spans its own zMin..zMax exactly', (_id, set) => {
    const image = readPng(path.join(repoRoot, 'public/sets', set.id, 'depth.png'));
    expect([image.width, image.height]).toEqual([1280, 720]);
    const map = decodeDepthMap(image, { mode: 'rgb24', zMin: set.zMin, zMax: set.zMax });
    expect(map.values).toHaveLength(1280 * 720);
    let min = Infinity;
    let max = -Infinity;
    let allFinite = true;
    for (const z of map.values) {
      if (!Number.isFinite(z)) allFinite = false;
      if (z < min) min = z;
      if (z > max) max = z;
    }
    expect(allFinite).toBe(true);
    expect(map.min).toBe(min);
    expect(map.max).toBe(max);
    // The shipped fixtures use the full 0x000000..0xFFFFFF range, so the decoded map must touch
    // both ends of the manifest scale.
    expect(Math.abs(min - set.zMin)).toBeLessThanOrEqual(ulpOf(set.zMin));
    expect(Math.abs(max - set.zMax)).toBeLessThanOrEqual(ulpOf(set.zMax));
  });

  it('scene-meadow-depth.png (gray8, 0..1) decodes through the red channel across the full range', () => {
    const image = readPng(path.join(repoRoot, 'public/demo/scene-meadow-depth.png'));
    expect([image.width, image.height]).toEqual([1672, 941]);
    const map = decodeDepthMap(image, { mode: 'gray8', zMin: 0, zMax: 1 });
    expect(map.values).toHaveLength(1672 * 941);
    let allFinite = true;
    for (const z of map.values) {
      if (!Number.isFinite(z) || z < 0 || z > 1) allFinite = false;
    }
    expect(allFinite).toBe(true);
    expect(map.min).toBe(0);
    expect(map.max).toBe(1);
  });
});

describe('depth-band splitting (ordered, feathered layers)', () => {
  it('splits the three-region fixture into near-to-far layers that match a brute-force oracle', () => {
    const { color, depth, grayScale } = bandedFixture();
    const map = decodeDepthMap(depth, grayScale);
    const options = { bands: 3, feather: 3 };
    const result = splitDepthBands(color, map, options);
    expect(result.bands).toBe(3);
    expect(result.feather).toBe(3);
    expect(result.layers).toHaveLength(3);
    expect(result.layers.map((l) => l.index)).toEqual([0, 1, 2]);
    expect(result.zNear).toBe(map.min);
    expect(result.zFar).toBe(map.max);

    const oracle = oracleLayers(map, options);
    oracle.forEach((want, b) => {
      const layer = result.layers[b]!;
      expect([layer.image.width, layer.image.height]).toEqual([color.width, color.height]);
      expect(layer.coverage).toBeCloseTo(want.coverage, 12);
      expect(layer.zNear).toBeCloseTo(want.zNear, 12);
      expect(layer.zFar).toBeCloseTo(want.zFar, 12);
      for (let i = 0; i < color.width * color.height; i += 1) {
        expect(layer.image.data[i * 4 + 3]).toBe(want.alpha[i]);
      }
    });
    // Ordered near to far: each band's z range sits below the next one's.
    expect(result.layers[0]!.zFar).toBeLessThanOrEqual(result.layers[1]!.zNear);
    expect(result.layers[1]!.zFar).toBeLessThanOrEqual(result.layers[2]!.zNear);
  });

  it('region interiors are alpha 255 in their own layer and 0 in the others, with source RGB kept', () => {
    const { color, depth, grayScale } = bandedFixture();
    const map = decodeDepthMap(depth, grayScale);
    const { layers } = splitDepthBands(color, map, { bands: 3, feather: 3 });
    const interiors = [
      { band: 0, x: 4 }, // near region, 4 px away from the cut at x = 19/20
      { band: 1, x: 30 }, // middle region
      { band: 2, x: 60 }, // far region, away from the island
    ];
    for (const { band, x } of interiors) {
      for (let y = 20; y < 40; y += 1) {
        const p = (y * color.width + x) * 4;
        const source = [color.data[p]!, color.data[p + 1]!, color.data[p + 2]!];
        for (let b = 0; b < 3; b += 1) {
          const layer = layers[b]!;
          expect(layer.image.data[p + 3]).toBe(b === band ? 255 : 0);
          expect([...layer.image.data.slice(p, p + 3)]).toEqual(b === band ? source : [0, 0, 0]);
        }
      }
    }
  });

  it('the hard boundary carries intermediate alpha samples, bounded by the declared feather width', () => {
    const { color, depth, grayScale } = bandedFixture();
    const map = decodeDepthMap(depth, grayScale);
    const bands = 3;
    const feather = 3;
    const { layers, zNear, zFar } = splitDepthBands(color, map, { bands, feather });
    const near = layers[0]!;

    // Boundary samples of the near layer, 2 px and 1 px from the cut at x = 19/20.
    for (let y = 0; y < color.height; y += 1) {
      expect(near.image.data[(y * color.width + 18) * 4 + 3]).toBe(170);
      expect(near.image.data[(y * color.width + 19) * 4 + 3]).toBe(85);
    }

    // Measured feather extent: every pixel with intermediate alpha (any layer) has a pixel of
    // another hard band strictly within the declared feather width.
    let intermediate = 0;
    const census = [0, 0, 0].map(() => ({ interior: 0, exterior: 0, feather: 0 }));
    let extent = 0;
    for (let b = 0; b < bands; b += 1) {
      const layer = layers[b]!;
      for (let y = 0; y < color.height; y += 1) {
        for (let x = 0; x < color.width; x += 1) {
          const a = layer.image.data[(y * color.width + x) * 4 + 3]!;
          if (a === 255) census[b]!.interior += 1;
          else if (a === 0) census[b]!.exterior += 1;
          else {
            census[b]!.feather += 1;
            intermediate += 1;
          }
          if (a === 0 || a === 255) continue;
          let nearest = Infinity;
          for (let dy = -feather; dy <= feather && nearest >= feather; dy += 1) {
            const ny = y + dy;
            if (ny < 0 || ny >= color.height) continue;
            for (let dx = -feather; dx <= feather; dx += 1) {
              const nx = x + dx;
              if (nx < 0 || nx >= color.width) continue;
              if (bandOf(map.values[ny * color.width + nx]!, zNear, zFar, bands) === b) continue;
              const d = Math.sqrt(dx * dx + dy * dy);
              if (d < nearest) nearest = d;
            }
          }
          expect(nearest).toBeLessThan(feather);
          extent = Math.max(extent, nearest);
        }
      }
    }
    expect(intermediate).toBeGreaterThan(0);
    console.log(
      `[depth bands] order [${layers.map((l) => l.index)}] dims ${color.width}x${color.height} ` +
        `census ${census.map((c) => `i${c.interior}/e${c.exterior}/f${c.feather}`).join(' ')} ` +
        `boundary alpha 170@x18 85@x19 measured feather extent ${extent.toFixed(2)} px (declared ${feather})`,
    );
  });

  it('feather 0 produces the pure hard cut: every alpha is exactly 0 or 255', () => {
    const { color, depth, grayScale } = bandedFixture();
    const map = decodeDepthMap(depth, grayScale);
    const { layers } = splitDepthBands(color, map, { bands: 3, feather: 0 });
    for (const layer of layers) {
      for (let i = 3; i < layer.image.data.length; i += 4) expect([0, 255]).toContain(layer.image.data[i]!);
    }
    const oracle = oracleLayers(map, { bands: 3, feather: 0 });
    oracle.forEach((want, b) => {
      for (let i = 0; i < map.width * map.height; i += 1) {
        expect(layers[b]!.image.data[i * 4 + 3]).toBe(want.alpha[i]);
      }
    });
  });

  it('an explicit z range narrows the bands and clamps out-of-range pixels into the edge bands', () => {
    const { color, depth, grayScale } = bandedFixture();
    const map = decodeDepthMap(depth, grayScale);
    const result = splitDepthBands(color, map, { bands: 3, feather: 0, zNear: 0.05, zFar: 0.55 });
    expect(result.zNear).toBe(0.05);
    expect(result.zFar).toBe(0.55);
    // Near region and island (z ~ 0.102) fall in band 0 = [0.05, 0.2167).
    expect(result.layers[0]!.coverage).toBeCloseTo((20 * 48 + 6 * 4) / (64 * 48), 12);
    // Nothing at all sits in band 1 = [0.2167, 0.3833).
    expect(result.layers[1]!.coverage).toBe(0);
    // Middle (z ~ 0.502) and far (z ~ 0.902, beyond zFar) both land in the farthest band; the
    // near island is carved out of the far region's pixels.
    expect(result.layers[2]!.coverage).toBeCloseTo((20 * 48 + 24 * 48 - 6 * 4) / (64 * 48), 12);
    expect(result.layers[2]!.image.data[(30 * color.width + 30) * 4 + 3]).toBe(255);
    expect(result.layers[2]!.image.data[(30 * color.width + 60) * 4 + 3]).toBe(255);
    // The near island belongs to band 0 together with the near region.
    expect(result.layers[0]!.image.data[(9 * color.width + 50) * 4 + 3]).toBe(255);
  });

  it('a constant depth map puts every pixel in the nearest band and leaves the others empty', () => {
    const color = solid(16, 8, [90, 90, 90, 255]);
    const depth = solid(16, 8, [128, 128, 128, 255]);
    const map = decodeDepthMap(depth, { mode: 'gray8', zMin: 0, zMax: 1 });
    const { layers } = splitDepthBands(color, map, { bands: 3, feather: 2 });
    expect(layers[0]!.coverage).toBe(1);
    expect(layers.slice(1).map((l) => l.coverage)).toEqual([0, 0]);
    for (let i = 3; i < layers[0]!.image.data.length; i += 4) expect(layers[0]!.image.data[i]!).toBe(255);
    for (const layer of layers.slice(1)) {
      for (let i = 3; i < layer.image.data.length; i += 4) expect(layer.image.data[i]!).toBe(0);
    }
  });

  it('defaults are 4 bands with a 4 px feather, and every pixel joins exactly one band', () => {
    const { color, depth, grayScale } = bandedFixture();
    const map = decodeDepthMap(depth, grayScale);
    expect(DEFAULT_DEPTH_BAND_OPTIONS).toEqual({ bands: 4, feather: 4 });
    const result = splitDepthBands(color, map);
    expect(result.bands).toBe(4);
    expect(result.feather).toBe(4);
    expect(result.layers).toHaveLength(4);
    expect(result.layers.reduce((sum, l) => sum + l.coverage, 0)).toBeCloseTo(1, 12);
    const oracle = oracleLayers(map, { bands: 4, feather: 4 });
    oracle.forEach((want, b) => {
      expect(result.layers[b]!.coverage).toBeCloseTo(want.coverage, 12);
      for (let i = 0; i < map.width * map.height; i += 1) {
        expect(result.layers[b]!.image.data[i * 4 + 3]).toBe(want.alpha[i]);
      }
    });
  });

  it('rejects broken options and mismatched inputs', () => {
    const { color, depth, grayScale } = bandedFixture();
    const map = decodeDepthMap(depth, grayScale);
    expect(() => splitDepthBands(color, map, { bands: 0, feather: 2 })).toThrow(RangeError);
    expect(() => splitDepthBands(color, map, { bands: 2.5, feather: 2 })).toThrow(RangeError);
    expect(() => splitDepthBands(color, map, { bands: 3, feather: -1 })).toThrow(RangeError);
    expect(() => splitDepthBands(color, map, { bands: 3, feather: 1.5 })).toThrow(RangeError);
    expect(() => splitDepthBands(color, map, { bands: 3, feather: 2, zNear: 0.5, zFar: 0.5 })).toThrow(RangeError);
    expect(() => splitDepthBands(color, map, { bands: 3, feather: 2, zNear: 0.9, zFar: 0.1 })).toThrow(RangeError);
    expect(() => splitDepthBands(blank(8, 8), map, { bands: 3, feather: 2 })).toThrow(RangeError);
    const broken: DepthMap = { ...map, values: new Float32Array(10) };
    expect(() => splitDepthBands(color, broken, { bands: 3, feather: 2 })).toThrow(RangeError);
  });
});

describe('real-fixture band acceptance (the five stage scenes and the meadow)', () => {
  it.each(stageSets.map((set) => [set.id, set] as const))(
    '%s splits into nonempty ordered layers with the default options',
    (_id, set) => {
      const depthImage = readPng(path.join(repoRoot, 'public/sets', set.id, 'depth.png'));
      const map = decodeDepthMap(depthImage, { mode: 'rgb24', zMin: set.zMin, zMax: set.zMax });
      const color = solid(depthImage.width, depthImage.height, [120, 120, 130, 255]);
      const result = splitDepthBands(color, map);
      expect(result.layers).toHaveLength(4);
      expect(result.layers.map((l) => l.index)).toEqual([0, 1, 2, 3]);
      let nonempty = 0;
      let feathered = 0;
      for (const layer of result.layers) {
        expect([layer.image.width, layer.image.height]).toEqual([depthImage.width, depthImage.height]);
        if (layer.coverage > 0) nonempty += 1;
        for (let i = 3; i < layer.image.data.length; i += 4) {
          const a = layer.image.data[i]!;
          if (a > 0 && a < 255) feathered += 1;
        }
      }
      expect(nonempty).toBeGreaterThanOrEqual(3);
      expect(result.layers.reduce((sum, l) => sum + l.coverage, 0)).toBeCloseTo(1, 9);
      // Ordered near to far: each band's z range sits below the next one's.
      for (let b = 1; b < result.layers.length; b += 1) {
        expect(result.layers[b]!.zNear).toBeGreaterThanOrEqual(result.layers[b - 1]!.zFar);
      }
      expect(feathered).toBeGreaterThan(0);
    },
  );

  it('the meadow sample splits into nonempty ordered gray8 bands', () => {
    const depthImage = readPng(path.join(repoRoot, 'public/demo/scene-meadow-depth.png'));
    const map = decodeDepthMap(depthImage, { mode: 'gray8', zMin: 0, zMax: 1 });
    const color = solid(depthImage.width, depthImage.height, [90, 140, 80, 255]);
    const result = splitDepthBands(color, map);
    expect(result.layers).toHaveLength(4);
    const nonempty = result.layers.filter((l) => l.coverage > 0).length;
    expect(nonempty).toBeGreaterThanOrEqual(3);
    expect(result.layers.reduce((sum, l) => sum + l.coverage, 0)).toBeCloseTo(1, 9);
  });
});
