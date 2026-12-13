import fs from 'node:fs';
import { PNG } from 'pngjs';
import type { RgbaImage } from '../../src/shared/image/rgba';

export type Rgba = readonly [number, number, number, number];

export function blank(width: number, height: number): RgbaImage {
  return { width, height, data: new Uint8ClampedArray(width * height * 4) };
}

export function setPixel(image: RgbaImage, x: number, y: number, color: Rgba): void {
  const i = (y * image.width + x) * 4;
  image.data.set(color, i);
}

export function getPixel(image: RgbaImage, x: number, y: number): [number, number, number, number] {
  const i = (y * image.width + x) * 4;
  return [image.data[i]!, image.data[i + 1]!, image.data[i + 2]!, image.data[i + 3]!];
}

export function fillRect(image: RgbaImage, x: number, y: number, w: number, h: number, color: Rgba): void {
  for (let row = y; row < y + h; row += 1) {
    for (let col = x; col < x + w; col += 1) setPixel(image, col, row, color);
  }
}

/** Decodes with pngjs, which is deliberately not the decoder under test. */
export function readPng(path: string): RgbaImage {
  const png = PNG.sync.read(fs.readFileSync(path));
  return { width: png.width, height: png.height, data: new Uint8ClampedArray(png.data) };
}

export function pngBytes(image: RgbaImage): Uint8Array {
  const png = new PNG({ width: image.width, height: image.height });
  png.data.set(image.data);
  return PNG.sync.write(png);
}

export function writePng(path: string, image: RgbaImage): void {
  fs.writeFileSync(path, pngBytes(image));
}

/**
 * Plain stack flood fill (8-connected, alpha >= 16). Returns 1-based component ids, 0 for background.
 * It exists only as an oracle that shares no code with the slicer.
 */
export function floodLabels(image: RgbaImage): { labels: Int32Array; count: number } {
  const { width, height } = image;
  const labels = new Int32Array(width * height);
  let count = 0;
  const stack: number[] = [];
  for (let start = 0; start < width * height; start += 1) {
    if (labels[start] !== 0 || image.data[start * 4 + 3]! < 16) continue;
    count += 1;
    labels[start] = count;
    stack.push(start);
    while (stack.length > 0) {
      const p = stack.pop()!;
      const px = p % width;
      const py = (p - px) / width;
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          const nx = px + dx;
          const ny = py + dy;
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
          const q = ny * width + nx;
          if (labels[q] !== 0 || image.data[q * 4 + 3]! < 16) continue;
          labels[q] = count;
          stack.push(q);
        }
      }
    }
  }
  return { labels, count };
}

/** Brute-force bounding box of alpha >= 16 inside a rectangle; no labelling, so it is independent of the slicer. */
export function scanBounds(
  image: RgbaImage,
  region: { x0: number; x1: number; y0?: number; y1?: number },
): { x: number; y: number; w: number; h: number } | null {
  const y0 = region.y0 ?? 0;
  const y1 = region.y1 ?? image.height;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -1;
  let maxY = -1;
  for (let y = y0; y < y1; y += 1) {
    for (let x = region.x0; x < region.x1; x += 1) {
      if (image.data[(y * image.width + x) * 4 + 3]! < 16) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  return maxX < 0 ? null : { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
}
