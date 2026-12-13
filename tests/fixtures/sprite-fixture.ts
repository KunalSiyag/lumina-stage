import type { RgbaImage } from '../../src/shared/image/rgba';
import type { ExportClip } from '../../src/shared/export/types';
import { blank, setPixel } from './synthetic';

/** The standard sprite fixture of library/exports.md: ten 64x64 frames, idle = 0-3 at 8 fps, run = 4-9 at 12 fps. */
export const CELL = 64;

export interface FrameOptions {
  /** A smooth colour ramp on the body, so a whole clip needs far more than 256 colours. */
  gradient?: boolean;
}

/**
 * One deterministic frame. Besides solid pixels it carries every alpha class an exporter must survive: edge
 * pixels with alpha 5, 127, 128, 230, and transparent pixels that still hold a colour (alpha 0, rgb set).
 */
export function fixtureFrame(index: number, options: FrameOptions = {}): RgbaImage {
  const image = blank(CELL, CELL);
  const left = 14 + (index % 5) * 3;
  const top = 10 + (index % 3) * 2;
  const w = 26;
  const h = 40;
  const base: [number, number, number] = [60 + index * 17, 120 + ((index * 53) % 100), 200 - index * 11];
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const color: [number, number, number] = options.gradient
        ? [(base[0] + x * 5) % 256, (base[1] + y * 4) % 256, (base[2] + x + y) % 256]
        : base;
      setPixel(image, left + x, top + y, [...color, 255]);
    }
  }
  for (let x = 0; x < w; x += 1) {
    setPixel(image, left + x, top - 1, [base[0], base[1], base[2], 230]);
    setPixel(image, left + x, top + h, [base[0], base[1], base[2], 5]);
  }
  for (let y = 0; y < h; y += 1) {
    setPixel(image, left - 1, top + y, [base[0], base[1], base[2], 127]);
    setPixel(image, left + w, top + y, [base[0], base[1], base[2], 128]);
  }
  setPixel(image, 3, 3, [255 - index, 17, 99, 0]);
  setPixel(image, 60, 61, [index * 9, 250, 3, 0]);
  setPixel(image, 5, 58, [200, 100, 50, 64]);
  return image;
}

export function standardClips(options: FrameOptions = {}): ExportClip[] {
  const frames = Array.from({ length: 10 }, (_, i) => fixtureFrame(i, options));
  return [
    { name: 'idle', fps: 8, loop: true, frames: frames.slice(0, 4) },
    { name: 'run', fps: 12, loop: true, frames: frames.slice(4) },
  ];
}

/** Seeded noise for exporter stress tests; `alpha: 'noise'` also randomises alpha, so most pixels are partly transparent. */
export function noiseFrame(width: number, height: number, seed: number, alpha: 'opaque' | 'noise' = 'noise'): RgbaImage {
  const image = blank(width, height);
  let state = (seed * 2654435761) >>> 0;
  for (let i = 0; i < width * height; i += 1) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    const v = state >>> 8;
    image.data[i * 4] = v & 255;
    image.data[i * 4 + 1] = (v >> 8) & 255;
    image.data[i * 4 + 2] = (v >> 16) & 255;
    image.data[i * 4 + 3] = alpha === 'opaque' ? 255 : state >>> 24;
  }
  return image;
}
