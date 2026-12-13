import { GIFEncoder, applyPalette, quantize } from 'gifenc';
import type { RgbaImage } from '../image/rgba';
import { assertFps, assertFrames, ownBytes } from './validate';

export interface GifOptions {
  fps: number;
  /** Loop forever (the default). `false` writes no loop extension, so the animation plays once. */
  loop?: boolean;
}

/** Alpha at or above this is solid. A GIF pixel is either fully opaque or fully transparent. */
export const GIF_ALPHA_THRESHOLD = 128;

/**
 * GIF stores delays in hundredths of a second. Browsers show anything under 2 as 10, so 2 is the floor.
 * 12 fps (8.33) becomes 8, which plays at 12.5 fps; APNG is the exact format.
 */
export function gifDelayCs(fps: number): number {
  assertFps(fps);
  return Math.max(2, Math.round(100 / fps));
}

const MAX_PALETTE = 256;
/**
 * gifenc's quantizer slows sharply with the number of occupied RGB565 bins: 15k bins (a real 700x768 normal map) take
 * about 1 s, a full 65k (white noise) takes 10 s or more. Past this count the colours are binned at 4 bits per channel.
 */
const MAX_BINS_565 = 20000;

const pack = (r: number, g: number, b: number): number => (r << 16) | (g << 8) | b;

/**
 * GIF89a with one global palette shared by every frame, one-bit alpha (see `GIF_ALPHA_THRESHOLD`) and an infinite loop.
 * A clip with at most 255 colours (256 without transparency) keeps them exactly; richer clips are quantized once for the
 * whole clip so colours do not flicker from frame to frame.
 */
export function encodeGif(frames: readonly RgbaImage[], options: GifOptions): Uint8Array<ArrayBuffer> {
  assertFps(options.fps);
  const { width, height } = assertFrames(frames);
  const delay = gifDelayCs(options.fps) * 10;

  const colors = new Map<number, number>();
  let transparent = false;
  let opaquePixels = 0;
  const bins = new Uint8Array(65536);
  let binCount = 0;
  for (const frame of frames) {
    const { data } = frame;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3]! < GIF_ALPHA_THRESHOLD) {
        transparent = true;
        continue;
      }
      opaquePixels += 1;
      const bin = ((data[i]! >> 3) << 11) | ((data[i + 1]! >> 2) << 5) | (data[i + 2]! >> 3);
      if (bins[bin] === 0) {
        bins[bin] = 1;
        binCount += 1;
      }
      // Counting stops one past the palette limit: a photo-like clip would otherwise grow this map to millions of entries.
      if (colors.size > MAX_PALETTE) continue;
      const key = pack(data[i]!, data[i + 1]!, data[i + 2]!);
      if (!colors.has(key)) colors.set(key, colors.size);
    }
  }

  const maxColors = transparent ? MAX_PALETTE - 1 : MAX_PALETTE;
  const exact = colors.size <= maxColors;
  let palette: number[][];
  if (exact) {
    palette = Array.from(colors.keys(), (key) => [(key >> 16) & 255, (key >> 8) & 255, key & 255]);
  } else {
    const solid = new Uint8Array(opaquePixels * 4);
    let at = 0;
    for (const frame of frames) {
      const { data } = frame;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3]! < GIF_ALPHA_THRESHOLD) continue;
        solid[at] = data[i]!;
        solid[at + 1] = data[i + 1]!;
        solid[at + 2] = data[i + 2]!;
        solid[at + 3] = 255;
        at += 4;
      }
    }
    palette = quantize(solid, maxColors, { format: binCount > MAX_BINS_565 ? 'rgb444' : 'rgb565' });
  }
  const transparentIndex = palette.length;
  if (transparent) palette = [...palette, [0, 0, 0]];
  while (palette.length < 2) palette = [...palette, [0, 0, 0]];

  const encoder = GIFEncoder();
  frames.forEach((frame, n) => {
    const { data } = frame;
    let indexed: Uint8Array;
    if (exact) {
      indexed = new Uint8Array(width * height);
      for (let p = 0; p < indexed.length; p += 1) {
        const o = p * 4;
        indexed[p] = data[o + 3]! < GIF_ALPHA_THRESHOLD ? transparentIndex : colors.get(pack(data[o]!, data[o + 1]!, data[o + 2]!))!;
      }
    } else {
      const solid = new Uint8Array(data.length);
      for (let o = 0; o < data.length; o += 4) {
        solid[o] = data[o]!;
        solid[o + 1] = data[o + 1]!;
        solid[o + 2] = data[o + 2]!;
        solid[o + 3] = 255;
      }
      indexed = applyPalette(solid, palette.slice(0, transparentIndex));
      if (transparent) {
        for (let p = 0; p < indexed.length; p += 1) if (data[p * 4 + 3]! < GIF_ALPHA_THRESHOLD) indexed[p] = transparentIndex;
      }
    }
    encoder.writeFrame(indexed, width, height, {
      palette: n === 0 ? palette : undefined,
      delay,
      repeat: options.loop === false ? -1 : 0,
      transparent,
      transparentIndex,
    });
  });
  encoder.finish();
  return ownBytes(encoder.bytes());
}
