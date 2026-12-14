import { cloneImage, createImage, cropImage, type Box, type RgbaImage } from '../image/rgba';
import { resizeRgba } from '../image/resize';
import { ALPHA_THRESHOLD } from './alpha';

export interface BinaryMaskInspection {
  width: number;
  height: number;
  whitePixels: number;
  blackPixels: number;
  invalidPixels: number;
  isBinary: boolean;
  whiteBounds: Box | null;
  isExactRectangle: boolean;
}

export type LocalCellEditOp =
  | { kind: 'flip-h' }
  | { kind: 'shift'; dx: number; dy: number }
  | { kind: 'clean-alpha'; threshold?: number };

export function assertBoxInBounds(width: number, height: number, box: Box): void {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new RangeError(`Image size must be positive integers, got ${width}x${height}.`);
  }
  const { x, y, w, h } = box;
  if (![x, y, w, h].every(Number.isInteger) || w < 1 || h < 1 || x < 0 || y < 0 || x + w > width || y + h > height) {
    throw new RangeError(`Cell box ${JSON.stringify(box)} must be an integer rectangle inside ${width}x${height}.`);
  }
}

/**
 * Builds a hard binary single-cell RGBA mask at the strip's exact dimensions:
 * pure opaque white (255,255,255,255) inside `box`, pure opaque black (0,0,0,255) everywhere outside,
 * with zero antialiased pixels.
 */
export function buildCellMask(width: number, height: number, box: Box): RgbaImage {
  assertBoxInBounds(width, height, box);
  const mask = createImage(width, height);
  const { data } = mask;
  const x0 = box.x;
  const y0 = box.y;
  const x1 = box.x + box.w;
  const y1 = box.y + box.h;

  for (let y = 0; y < height; y += 1) {
    const insideY = y >= y0 && y < y1;
    const rowOffset = y * width * 4;
    for (let x = 0; x < width; x += 1) {
      const offset = rowOffset + x * 4;
      if (insideY && x >= x0 && x < x1) {
        data[offset] = 255;
        data[offset + 1] = 255;
        data[offset + 2] = 255;
        data[offset + 3] = 255;
      } else {
        data[offset] = 0;
        data[offset + 1] = 0;
        data[offset + 2] = 0;
        data[offset + 3] = 255;
      }
    }
  }
  return mask;
}

/** Verifies that a mask holds only pure opaque black/white pixels and reports the exact white rectangle. */
export function inspectBinaryMask(mask: RgbaImage): BinaryMaskInspection {
  const { width, height, data } = mask;
  let whitePixels = 0;
  let blackPixels = 0;
  let invalidPixels = 0;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < height; y += 1) {
    const rowOffset = y * width * 4;
    for (let x = 0; x < width; x += 1) {
      const offset = rowOffset + x * 4;
      const r = data[offset]!;
      const g = data[offset + 1]!;
      const b = data[offset + 2]!;
      const a = data[offset + 3]!;
      if (r === 255 && g === 255 && b === 255 && a === 255) {
        whitePixels += 1;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      } else if (r === 0 && g === 0 && b === 0 && a === 255) {
        blackPixels += 1;
      } else {
        invalidPixels += 1;
      }
    }
  }

  const whiteBounds: Box | null =
    maxX >= minX && maxY >= minY
      ? { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 }
      : null;

  const isExactRectangle =
    invalidPixels === 0 &&
    whiteBounds !== null &&
    whitePixels === whiteBounds.w * whiteBounds.h;

  return {
    width,
    height,
    whitePixels,
    blackPixels,
    invalidPixels,
    isBinary: invalidPixels === 0,
    whiteBounds,
    isExactRectangle,
  };
}

/**
 * Commits a patch strictly inside `box` of a fresh clone of `strip`.
 * Accepts either a cell-sized patch (`box.w x box.h`) or a full-strip candidate (`strip.width x strip.height`,
 * or any size when `allowResize` is true). Every pixel outside `box` stays byte-identical to `strip`.
 */
export function applyCellPatch(
  strip: RgbaImage,
  patch: RgbaImage,
  box: Box,
  options: { allowResize?: boolean } = {},
): RgbaImage {
  assertBoxInBounds(strip.width, strip.height, box);
  const out = cloneImage(strip);

  if (patch.width === box.w && patch.height === box.h) {
    for (let row = 0; row < box.h; row += 1) {
      const srcStart = row * box.w * 4;
      const dstStart = ((box.y + row) * strip.width + box.x) * 4;
      out.data.set(patch.data.subarray(srcStart, srcStart + box.w * 4), dstStart);
    }
    return out;
  }

  let fullPatch: RgbaImage;
  if (patch.width === strip.width && patch.height === strip.height) {
    fullPatch = patch;
  } else if (options.allowResize) {
    fullPatch = resizeRgba(patch, strip.width, strip.height);
  } else {
    throw new RangeError(
      `Patch size ${patch.width}x${patch.height} does not match cell ${box.w}x${box.h} or strip ${strip.width}x${strip.height}.`,
    );
  }

  for (let row = 0; row < box.h; row += 1) {
    const start = ((box.y + row) * strip.width + box.x) * 4;
    out.data.set(fullPatch.data.subarray(start, start + box.w * 4), start);
  }
  return out;
}

/** Applies a deterministic local RGBA edit strictly inside `box`, leaving every pixel outside `box` untouched. */
export function applyLocalCellEdit(strip: RgbaImage, box: Box, op: LocalCellEditOp): RgbaImage {
  assertBoxInBounds(strip.width, strip.height, box);
  const cell = cropImage(strip, box);
  const edited = createImage(cell.width, cell.height);

  switch (op.kind) {
    case 'flip-h': {
      for (let y = 0; y < cell.height; y += 1) {
        const rowOffset = y * cell.width * 4;
        for (let x = 0; x < cell.width; x += 1) {
          const src = rowOffset + (cell.width - 1 - x) * 4;
          const dst = rowOffset + x * 4;
          edited.data[dst] = cell.data[src]!;
          edited.data[dst + 1] = cell.data[src + 1]!;
          edited.data[dst + 2] = cell.data[src + 2]!;
          edited.data[dst + 3] = cell.data[src + 3]!;
        }
      }
      break;
    }
    case 'shift': {
      const dx = Math.trunc(op.dx);
      const dy = Math.trunc(op.dy);
      for (let y = 0; y < cell.height; y += 1) {
        const srcY = y - dy;
        if (srcY < 0 || srcY >= cell.height) continue;
        for (let x = 0; x < cell.width; x += 1) {
          const srcX = x - dx;
          if (srcX < 0 || srcX >= cell.width) continue;
          const src = (srcY * cell.width + srcX) * 4;
          const dst = (y * cell.width + x) * 4;
          edited.data[dst] = cell.data[src]!;
          edited.data[dst + 1] = cell.data[src + 1]!;
          edited.data[dst + 2] = cell.data[src + 2]!;
          edited.data[dst + 3] = cell.data[src + 3]!;
        }
      }
      break;
    }
    case 'clean-alpha': {
      const threshold = op.threshold ?? ALPHA_THRESHOLD;
      edited.data.set(cell.data);
      for (let i = 0; i < edited.data.length; i += 4) {
        if (edited.data[i + 3]! < threshold) {
          edited.data[i] = 0;
          edited.data[i + 1] = 0;
          edited.data[i + 2] = 0;
          edited.data[i + 3] = 0;
        }
      }
      break;
    }
    default: {
      const exhaustive: never = op;
      throw new TypeError(`Unknown local cell edit "${String(exhaustive)}".`);
    }
  }

  return applyCellPatch(strip, edited, box);
}
