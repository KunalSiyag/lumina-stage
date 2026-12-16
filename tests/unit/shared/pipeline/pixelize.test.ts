import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  BAYER_2X2,
  BAYER_4X4,
  DEFAULT_PIXELIZE_OPTIONS,
  FIXED_PALETTES,
  PICO_8,
  detectGrid,
  oklabToRgb,
  pixelizeCharacter,
  rgbToOklab,
} from '../../../../src/shared/pipeline/pixelize';
import type { RgbaImage } from '../../../../src/shared/image/rgba';
import { blank, fillRect, getPixel, readPng, setPixel } from '../../../fixtures/synthetic';
import { UPLOAD_FIXTURES, buildNoise256 } from '../../../fixtures/upload/builders';

type Rgb = readonly [number, number, number];

const uploadDir = path.resolve(__dirname, '../../../fixtures/upload');
const noisePath = path.join(uploadDir, 'noise-256.png');

// ---------------------------------------------------------------- helpers

/** Seven distinct colours; index (5*nx + 3*ny + phase) % 7 makes horizontal and vertical
 *  native neighbours differ, which is what a detectable lattice needs. */
const LATTICE_COLOURS: readonly Rgb[] = [
  [255, 0, 77],
  [255, 163, 0],
  [0, 228, 54],
  [41, 173, 255],
  [126, 37, 83],
  [255, 241, 232],
  [29, 43, 83],
];

/** Fake-pixel art: nativeW x nativeH cells of `scale` px each, one flat colour per cell. */
function latticeFrame(nativeW: number, nativeH: number, scale: number, phase: number): RgbaImage {
  const image = blank(nativeW * scale, nativeH * scale);
  for (let ny = 0; ny < nativeH; ny += 1) {
    for (let nx = 0; nx < nativeW; nx += 1) {
      const [r, g, b] = LATTICE_COLOURS[(5 * nx + 3 * ny + phase) % 7]!;
      fillRect(image, nx * scale, ny * scale, scale, scale, [r, g, b, 255]);
    }
  }
  return image;
}

/** A three-frame character whose every frame lives on the same exact 4-px lattice. */
const fourLatticeCharacter = (): RgbaImage[] => [
  latticeFrame(16, 16, 4, 0),
  latticeFrame(16, 16, 4, 3),
  latticeFrame(16, 16, 4, 5),
];

/** Three frames whose colour sets overlap: the union is five colours, no frame shows them all. */
function twoColourFrame(left: Rgb, right: Rgb): RgbaImage {
  const image = blank(8, 8);
  fillRect(image, 0, 0, 4, 8, [left[0], left[1], left[2], 255]);
  fillRect(image, 4, 0, 4, 8, [right[0], right[1], right[2], 255]);
  return image;
}

const sharedCharacter = (): RgbaImage[] => [
  twoColourFrame([200, 60, 40], [41, 173, 255]),
  twoColourFrame([29, 43, 83], [126, 37, 83]),
  twoColourFrame([255, 163, 0], [200, 60, 40]),
];
const SHARED_PALETTE: Rgb[] = [
  [29, 43, 83],
  [41, 173, 255],
  [126, 37, 83],
  [200, 60, 40],
  [255, 163, 0],
];

/** Horizontal colour gradient with an alpha ramp on the last row, so quantization and
 *  alpha binarization are both exercised. */
function gradientFrame(): RgbaImage {
  const image = blank(32, 4);
  for (let x = 0; x < 32; x += 1) {
    const r = Math.round((255 * x) / 31);
    const b = Math.round((255 * (31 - x)) / 31);
    for (let y = 0; y < 3; y += 1) setPixel(image, x, y, [r, 128, b, 255]);
    setPixel(image, x, 3, [r, 128, b, 8 * x]);
  }
  return image;
}

function solidFrame(width: number, height: number, colour: Rgb): RgbaImage {
  const image = blank(width, height);
  fillRect(image, 0, 0, width, height, [colour[0], colour[1], colour[2], 255]);
  return image;
}

function opaqueColours(frame: RgbaImage): Set<string> {
  const seen = new Set<string>();
  for (let i = 0; i < frame.data.length; i += 4) {
    if (frame.data[i + 3]! === 255) seen.add(`${frame.data[i]},${frame.data[i + 1]},${frame.data[i + 2]}`);
  }
  return seen;
}

function pixelKey(frame: RgbaImage, x: number, y: number): string {
  const [r, g, b] = getPixel(frame, x, y);
  return `${r},${g},${b}`;
}

function countBytes(a: RgbaImage, b: RgbaImage): number {
  let diff = 0;
  for (let i = 0; i < a.data.length; i += 1) if (a.data[i] !== b.data[i]) diff += 1;
  return diff;
}

// ---------------------------------------------------- VAL-PIXEL-001: grid detection

describe('grid detection (VAL-PIXEL-001)', () => {
  it('recovers an exact 4-pixel lattice across a multi-frame character with confidence >= 0.8', () => {
    const detection = detectGrid(fourLatticeCharacter());
    expect(detection).toMatchObject({ x: 4, y: 4, reliable: true, frameCount: 3 });
    expect(detection.confidence).toBeGreaterThanOrEqual(0.8);
    // One 64x64 frame holds 64 rows x 16 four-wide content windows; three frames pool them.
    expect(detection.windowsX).toBe(3 * 64 * 16);
    expect(detection.windowsY).toBe(3 * 64 * 16);
  });

  it('reports unstructured noise as unreliable instead of presenting an arbitrary lattice', () => {
    expect(fs.existsSync(noisePath)).toBe(true);
    expect(Object.keys(UPLOAD_FIXTURES)).toContain('noise-256.png');
    const noise = readPng(noisePath);
    expect([noise.width, noise.height]).toEqual([256, 256]);
    // Opaque, and genuinely unstructured: virtually no pair of horizontal neighbours matches.
    let equal = 0;
    let pairs = 0;
    for (let y = 0; y < 256; y += 1) {
      for (let x = 0; x + 1 < 256; x += 1) {
        pairs += 1;
        const i = (y * 256 + x) * 4;
        if (
          noise.data[i] === noise.data[i + 4] &&
          noise.data[i + 1] === noise.data[i + 5] &&
          noise.data[i + 2] === noise.data[i + 6]
        ) {
          equal += 1;
        }
      }
    }
    expect(equal / pairs).toBeLessThan(0.01);

    const detection = detectGrid([noise]);
    expect(detection.reliable).toBe(false);
    expect(detection.confidence).toBeLessThanOrEqual(0.3);
    expect([detection.x, detection.y]).toEqual([1, 1]);
  });

  it('pools the character once: per-frame grids flicker where the character grid is stable', () => {
    const mixed = [latticeFrame(16, 16, 4, 0), latticeFrame(8, 8, 8, 0), latticeFrame(16, 16, 4, 5)];
    // Per-frame detection flickers 4, 8, 4 - the exact jitter the character-level pass avoids.
    expect(detectGrid([mixed[0]!])).toMatchObject({ x: 4, reliable: true });
    expect(detectGrid([mixed[1]!])).toMatchObject({ x: 8, reliable: true });
    const pooled = detectGrid(mixed);
    expect(pooled).toMatchObject({ x: 4, y: 4, reliable: true, frameCount: 3 });
    expect(pooled.confidence).toBeGreaterThanOrEqual(0.5);
  });

  it('consumes every frame in one pass, pooling the window counts', () => {
    const frame = latticeFrame(16, 16, 4, 0);
    const single = detectGrid([frame]);
    const triple = detectGrid([frame, frame, frame]);
    expect(triple.frameCount).toBe(3);
    expect(single.frameCount).toBe(1);
    expect(triple.windowsX).toBe(3 * single.windowsX);
    expect(triple.windowsY).toBe(3 * single.windowsY);
    expect(triple.x).toBe(single.x);
  });

  it('keeps tiny sprites unreliable: a perfect lattice with too few samples is not certain', () => {
    const detection = detectGrid([latticeFrame(2, 2, 4, 0)]);
    expect(detection).toMatchObject({ x: 4, y: 4 });
    expect(detection.reliable).toBe(false);
  });

  it('rejects empty input and malformed frames', () => {
    expect(() => detectGrid([])).toThrow(RangeError);
    expect(() => detectGrid([{ width: 4, height: 4, data: new Uint8ClampedArray(10) }])).toThrow(RangeError);
  });
});

// -------------------------------------------- VAL-PIXEL-003: OKLab and shared palettes

describe('OKLab conversion and shared palettes (VAL-PIXEL-003)', () => {
  // Reference values computed with the published OKLab formulas in a standalone script
  // (independent of this module): sRGB -> linear -> LMS -> cube roots -> OKLab.
  const OKLAB_REFERENCE: readonly [Rgb, readonly [number, number, number]][] = [
    [[255, 0, 0], [0.627955360615, 0.224863061066, 0.125846298531]],
    [[0, 255, 0], [0.866439611536, -0.233887574188, 0.179498479897]],
    [[0, 0, 255], [0.452013718385, -0.032456984169, -0.311528147678]],
    [[255, 255, 255], [0.999999993474, 0.000000000081, 0.000000037274]],
    [[0, 0, 0], [0, 0, 0]],
    [[255, 163, 0], [0.789172373926, 0.059623348632, 0.160633466620]],
    [[29, 43, 83], [0.299726886538, -0.003533988086, -0.074767798281]],
    [[126, 37, 83], [0.416937961914, 0.129969298495, -0.017183704904]],
    [[41, 173, 255], [0.717807364224, -0.073660970760, -0.142491119529]],
    [[200, 60, 40], [0.559874258452, 0.153980846228, 0.093288625298]],
  ];

  it('converts RGB to OKLab exactly as the published formulas do', () => {
    for (const [rgb, lab] of OKLAB_REFERENCE) {
      const got = rgbToOklab(rgb);
      expect(got[0]).toBeCloseTo(lab[0], 9);
      expect(got[1]).toBeCloseTo(lab[1], 9);
      expect(got[2]).toBeCloseTo(lab[2], 9);
    }
  });

  it('inverts OKLab back to the exact input bytes', () => {
    for (const [rgb] of OKLAB_REFERENCE) {
      expect(oklabToRgb(rgbToOklab(rgb))).toEqual(rgb);
    }
  });

  it('clusters k-means palettes to independently calculated cluster means', () => {
    // Three tight colour pairs, four pixels per colour, grid 1: the samples are the pixels.
    const image = blank(8, 3);
    fillRect(image, 0, 0, 4, 1, [200, 60, 40, 255]);
    fillRect(image, 4, 0, 4, 1, [190, 70, 50, 255]);
    fillRect(image, 0, 1, 4, 1, [20, 160, 170, 255]);
    fillRect(image, 4, 1, 4, 1, [30, 150, 180, 255]);
    fillRect(image, 0, 2, 4, 1, [240, 220, 60, 255]);
    fillRect(image, 4, 2, 4, 1, [230, 210, 70, 255]);

    const result = pixelizeCharacter([image], { grid: 1, paletteSize: 3 });
    // Expected palette = the OKLab mean of each pair converted back to sRGB bytes,
    // computed standalone: (195,65,45), (25,155,175), (235,215,65), sorted by RGB.
    expect(result.paletteSource).toBe('auto');
    expect(result.palette).toEqual([
      [25, 155, 175],
      [195, 65, 45],
      [235, 215, 65],
    ]);
    const out = result.frames[0]!;
    const colours = opaqueColours(out);
    expect(colours.size).toBe(3);
    for (const colour of result.palette) expect(colours.has(`${colour[0]},${colour[1]},${colour[2]}`)).toBe(true);
  });

  it('shares one automatic palette of at most eight colours across every frame of the character', () => {
    const result = pixelizeCharacter(sharedCharacter(), { grid: 1, paletteSize: 8 });
    expect(result.paletteSource).toBe('auto');
    expect(result.palette).toEqual(SHARED_PALETTE);

    const members = new Set(SHARED_PALETTE.map((c) => `${c[0]},${c[1]},${c[2]}`));
    const perFrame = result.frames.map((frame) => opaqueColours(frame));
    for (const colours of perFrame) {
      expect(colours.size).toBe(2);
      for (const colour of colours) expect(members.has(colour)).toBe(true);
    }
    // Each frame keeps exactly its own two input colours: they are palette members at distance 0.
    expect(perFrame[0]).toEqual(new Set(['200,60,40', '41,173,255']));
    expect(perFrame[1]).toEqual(new Set(['29,43,83', '126,37,83']));
    expect(perFrame[2]).toEqual(new Set(['255,163,0', '200,60,40']));
    const union = new Set(perFrame.flatMap((colours) => [...colours]));
    expect(union.size).toBeLessThanOrEqual(8);
    expect(union.size).toBe(5);
  });

  it('maps every opaque pixel onto a member of the bundled PICO-8 palette', () => {
    const result = pixelizeCharacter(sharedCharacter(), { grid: 1, palette: 'pico-8' });
    expect(result.paletteSource).toBe('fixed');
    expect(result.paletteName).toBe('PICO-8');
    expect(result.palette).toHaveLength(16);

    // The documented PICO-8 set, decoded from hex independently of the module.
    const picoHex = ['#000000', '#1D2B53', '#7E2553', '#008751', '#AB5236', '#5F574F', '#C2C3C7', '#FFF1E8',
      '#FF004D', '#FFA300', '#FFEC27', '#00E436', '#29ADFF', '#83769C', '#FF77A8', '#FFCCAA'];
    const picoRgb = picoHex.map((hex) => [
      Number.parseInt(hex.slice(1, 3), 16),
      Number.parseInt(hex.slice(3, 5), 16),
      Number.parseInt(hex.slice(5, 7), 16),
    ]);
    expect(PICO_8.name).toBe('PICO-8');
    expect(PICO_8.colors).toEqual(picoRgb);
    expect(FIXED_PALETTES['pico-8']).toBe(PICO_8);

    const members = new Set(picoRgb.map((c) => `${c[0]},${c[1]},${c[2]}`));
    for (const frame of result.frames) {
      for (let i = 0; i < frame.data.length; i += 4) {
        if (frame.data[i + 3]! !== 255) continue;
        expect(members.has(`${frame.data[i]},${frame.data[i + 1]},${frame.data[i + 2]}`)).toBe(true);
      }
    }
    // Input colours that are themselves PICO-8 members survive byte for byte
    // ((41,173,255) = #29ADFF, (255,163,0) = #FFA300); (200,60,40) is not a member and
    // snaps to (171,82,54) = #AB5236, its OKLab nearest (dist 0.0037 vs 0.0135 runner-up,
    // verified independently with the published formulas).
    expect(opaqueColours(result.frames[0]!)).toEqual(new Set(['41,173,255', '171,82,54']));
    expect(opaqueColours(result.frames[2]!)).toEqual(new Set(['255,163,0', '171,82,54']));
  });
});

// ------------------------------------------------ VAL-PIXEL-004: ordered dithering

describe('ordered dithering (VAL-PIXEL-004)', () => {
  const character = (): RgbaImage[] => [gradientFrame(), solidFrame(32, 4, [100, 100, 100]), gradientFrame()];

  it('defaults to off', () => {
    expect(DEFAULT_PIXELIZE_OPTIONS.dither).toBe('off');
    expect(pixelizeCharacter([gradientFrame()], { grid: 1 }).dither).toBe('off');
  });

  it('exposes the documented Bayer matrices', () => {
    expect(BAYER_2X2).toEqual([[0, 2], [3, 1]]);
    expect(BAYER_4X4).toEqual([[0, 8, 2, 10], [12, 4, 14, 6], [3, 11, 1, 9], [15, 7, 13, 5]]);
  });

  it('is deterministic: repeated runs are byte-identical in every mode', () => {
    for (const dither of ['off', 'bayer2', 'bayer4'] as const) {
      const first = pixelizeCharacter(character(), { grid: 1, dither });
      const second = pixelizeCharacter(character(), { grid: 1, dither });
      expect(second.frames.map((f) => [...f.data])).toEqual(first.frames.map((f) => [...f.data]));
      expect(second.palette).toEqual(first.palette);
    }
  });

  it('gives two identical frames in one character sheet identical dither patterns', () => {
    for (const dither of ['bayer2', 'bayer4'] as const) {
      const { frames } = pixelizeCharacter(character(), { grid: 1, dither });
      expect(Buffer.from(frames[2]!.data).equals(Buffer.from(frames[0]!.data))).toBe(true);
      // The comparison is not vacuous: the middle frame is different content.
      expect(Buffer.from(frames[1]!.data).equals(Buffer.from(frames[0]!.data))).toBe(false);
    }
  });

  it('changes at least one quantizable pixel while preserving the palette limit', () => {
    const frames = [gradientFrame()];
    const off = pixelizeCharacter(frames, { grid: 1, paletteSize: 8 });
    const on = pixelizeCharacter(frames, { grid: 1, paletteSize: 8, dither: 'bayer4' });
    expect(on.dither).toBe('bayer4');
    expect(on.palette).toEqual(off.palette); // dithering never changes the shared palette
    expect(countBytes(off.frames[0]!, on.frames[0]!)).toBeGreaterThan(0);

    const colours = opaqueColours(on.frames[0]!);
    expect(colours.size).toBeLessThanOrEqual(8);
    expect(colours.size).toBeGreaterThan(1);
  });

  it('tiles the Bayer pattern on the output pixel grid', () => {
    // A flat frame dithered against a grey ramp: the output colour depends only on the
    // Bayer cell phase, so it must repeat with the matrix size on both axes.
    const greys: Rgb[] = [[0, 0, 0], [36, 36, 36], [73, 73, 73], [109, 109, 109], [145, 145, 145], [182, 182, 182], [218, 218, 218], [255, 255, 255]];
    for (const [dither, size] of [['bayer2', 2], ['bayer4', 4]] as const) {
      const { frames } = pixelizeCharacter([solidFrame(16, 16, [120, 120, 120])], { grid: 1, palette: greys, dither });
      const out = frames[0]!;
      for (let y = 0; y < 16; y += 1) {
        for (let x = 0; x < 16; x += 1) {
          if (x + size < 16) expect(pixelKey(out, x + size, y)).toBe(pixelKey(out, x, y));
          if (y + size < 16) expect(pixelKey(out, x, y + size)).toBe(pixelKey(out, x, y));
        }
      }
      // The pattern really modulates the flat colour: more than one palette entry appears.
      expect(opaqueColours(out).size).toBeGreaterThan(1);
      // And every opaque output colour is one of the manual palette entries.
      const members = new Set(greys.map((c) => `${c[0]},${c[1]},${c[2]}`));
      for (const colour of opaqueColours(out)) expect(members.has(colour)).toBe(true);
    }
  });
});

// ------------------------------------------------- VAL-PIXEL-005: binary alpha

describe('binary alpha at the midpoint (VAL-PIXEL-005)', () => {
  const alphaFixture = (): RgbaImage => {
    const image = blank(6, 1);
    for (const [i, a] of [0, 1, 127, 128, 254, 255].entries()) {
      setPixel(image, i, 0, [10 + i * 40, 90, 160, a]);
    }
    return image;
  };

  it('binarizes the six boundary alphas at 128 and nothing else appears', () => {
    const { frames } = pixelizeCharacter([alphaFixture()], { grid: 1, palette: 'pico-8' });
    const out = frames[0]!;
    expect([out.width, out.height]).toEqual([6, 1]);
    expect([0, 1, 127, 128, 254, 255].map((_, i) => getPixel(out, i, 0)[3])).toEqual([0, 0, 0, 255, 255, 255]);
    const seen = new Set<number>();
    for (let i = 3; i < out.data.length; i += 4) seen.add(out.data[i]!);
    expect(seen).toEqual(new Set([0, 255]));
  });

  it('never resurrects transparent pixels as an opaque matte, with or without dither', () => {
    for (const dither of ['off', 'bayer4'] as const) {
      const source = alphaFixture();
      const before = [0, 1, 127, 128, 254, 255].filter((a) => a < 128).length;
      const { frames } = pixelizeCharacter([source], { grid: 1, paletteSize: 8, dither });
      const out = frames[0]!;
      const after = [...out.data].filter((_, i) => i % 4 === 3 && out.data[i] === 0).length;
      expect(after).toBe(before); // 3 in, 3 out
      for (let i = 3; i < out.data.length; i += 4) expect(out.data[i] === 0 || out.data[i] === 255).toBe(true);
      // The three sub-midpoint pixels are exactly the transparent outputs.
      expect([0, 1, 2].map((i) => getPixel(out, i, 0)[3])).toEqual([0, 0, 0]);
    }
  });

  it('uses the mean alpha of a full block at the midpoint', () => {
    const image = blank(8, 2);
    // Block 0: alphas 255,0,0,0 -> mean 63.75 -> transparent.
    setPixel(image, 0, 0, [10, 10, 10, 255]);
    // Block 1: alphas 255,255,0,0 -> mean 127.5 -> transparent.
    setPixel(image, 2, 0, [20, 20, 20, 255]);
    setPixel(image, 3, 0, [20, 20, 20, 255]);
    // Block 2: alphas 255,255,255,0 -> mean 191.25 -> opaque.
    setPixel(image, 4, 0, [30, 30, 30, 255]);
    setPixel(image, 5, 0, [30, 30, 30, 255]);
    setPixel(image, 4, 1, [30, 30, 30, 255]);
    // Block 3: alphas 128 x4 -> mean 128 -> opaque.
    fillRect(image, 6, 0, 2, 2, [40, 40, 40, 128]);
    const { frames } = pixelizeCharacter([image], { grid: 2, palette: 'pico-8' });
    const out = frames[0]!;
    expect([out.width, out.height]).toEqual([4, 1]);
    expect([0, 1, 2, 3].map((i) => getPixel(out, i, 0)[3])).toEqual([0, 0, 255, 255]);
  });
});

// --------------------------------------------- manual override, dimensions, edges

describe('pixel conversion contract', () => {
  it('a manual grid always wins over detection and divides divisible dimensions exactly', () => {
    const noise = readPng(noisePath);
    const result = pixelizeCharacter([noise], { grid: 4, palette: 'pico-8' });
    expect(result.gridSource).toBe('manual');
    expect(result.detection).toBeNull();
    expect(result.grid).toEqual({ x: 4, y: 4 });
    expect(result.frames[0]!.width).toBe(64);
    expect(result.frames[0]!.height).toBe(64);
  });

  it('reports the detection it used when no manual grid is given', () => {
    const result = pixelizeCharacter(fourLatticeCharacter(), { paletteSize: 8 });
    expect(result.gridSource).toBe('detected');
    expect(result.grid).toEqual({ x: 4, y: 4 });
    expect(result.detection).toMatchObject({ x: 4, y: 4, reliable: true });
    expect(result.frames.map((f) => [f.width, f.height])).toEqual([
      [16, 16],
      [16, 16],
      [16, 16],
    ]);
  });

  it('accepts separate x and y grid steps and non-divisible frames round up', () => {
    const image = blank(7, 5);
    fillRect(image, 0, 0, 7, 5, [10, 200, 90, 255]);
    const { frames } = pixelizeCharacter([image], { grid: { x: 2, y: 2 }, palette: 'pico-8' });
    expect([frames[0]!.width, frames[0]!.height]).toEqual([4, 3]);
  });

  it('a grid larger than the frame yields a single output pixel', () => {
    const { frames } = pixelizeCharacter([solidFrame(4, 4, [10, 200, 90])], { grid: 16, palette: 'pico-8' });
    expect([frames[0]!.width, frames[0]!.height]).toEqual([1, 1]);
    expect(getPixel(frames[0]!, 0, 0)[3]).toBe(255);
  });

  it('handles an all-transparent character with an empty automatic palette', () => {
    const result = pixelizeCharacter([blank(4, 4)], { grid: 2, palette: 'auto' });
    expect(result.palette).toEqual([]);
    expect(result.frames[0]!.width).toBe(2);
    for (let i = 3; i < result.frames[0]!.data.length; i += 4) expect(result.frames[0]!.data[i]!).toBe(0);
  });

  it('is end-to-end deterministic with an automatic palette', () => {
    const character = [latticeFrame(16, 16, 4, 0), latticeFrame(8, 8, 8, 0), latticeFrame(16, 16, 4, 5)];
    const one = pixelizeCharacter(character, { grid: 4, paletteSize: 8, dither: 'bayer4' });
    const two = pixelizeCharacter(character, { grid: 4, paletteSize: 8, dither: 'bayer4' });
    expect(two.palette).toEqual(one.palette);
    expect(two.frames.map((f) => [...f.data])).toEqual(one.frames.map((f) => [...f.data]));
  });

  it('the committed noise fixture is exactly what the deterministic builder draws', () => {
    expect(Buffer.from(readPng(noisePath).data).equals(Buffer.from(buildNoise256().data))).toBe(true);
    expect(Buffer.from(buildNoise256().data).equals(Buffer.from(buildNoise256().data))).toBe(true);
  });

  it('rejects invalid options', () => {
    const frames = [solidFrame(4, 4, [10, 200, 90])];
    expect(() => pixelizeCharacter([], {})).toThrow(RangeError);
    expect(() => pixelizeCharacter(frames, { grid: 0 })).toThrow(RangeError);
    expect(() => pixelizeCharacter(frames, { grid: 1.5 })).toThrow(RangeError);
    expect(() => pixelizeCharacter(frames, { grid: { x: 2, y: 0 } })).toThrow(RangeError);
    expect(() => pixelizeCharacter(frames, { palette: 'not-a-palette' })).toThrow(RangeError);
    expect(() => pixelizeCharacter(frames, { paletteSize: 0 })).toThrow(RangeError);
    expect(() => pixelizeCharacter(frames, { dither: 'bayer8' as never })).toThrow(RangeError);
    expect(() => pixelizeCharacter(frames, { ditherStrength: -1 })).toThrow(RangeError);
    expect(() => pixelizeCharacter(frames, { palette: [[0, 0, 999]] })).toThrow(RangeError);
    expect(() => pixelizeCharacter([{ width: 4, height: 4, data: new Uint8ClampedArray(10) }], {})).toThrow(RangeError);
  });
});
