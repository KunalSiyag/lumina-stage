import { describe, expect, it } from 'vitest';
import { PNG } from 'pngjs';
import { encodePng } from '../../../../src/shared/export/png';
import { rgbaHash } from '../../../../src/shared/image/hash';
import { cropImage } from '../../../../src/shared/image/rgba';
import { alignFrames, alignSingleFrame } from '../../../../src/shared/pipeline/align';
import {
  applyCellPatch,
  applyLocalCellEdit,
  buildCellMask,
  inspectBinaryMask,
} from '../../../../src/shared/pipeline/repair';
import { blank, fillRect } from '../../../fixtures/synthetic';

const BOXES = [
  { x: 4, y: 6, w: 20, h: 28 },
  { x: 32, y: 4, w: 22, h: 30 },
  { x: 62, y: 8, w: 18, h: 26 },
  { x: 88, y: 5, w: 24, h: 29 },
] as const;

function fourFrameStrip() {
  const image = blank(120, 40);
  fillRect(image, 6, 8, 12, 22, [220, 60, 40, 255]);
  fillRect(image, 34, 6, 14, 24, [40, 180, 90, 255]);
  fillRect(image, 34, 6, 6, 8, [250, 220, 60, 255]); // asymmetric detail for flip/shift checks
  fillRect(image, 64, 10, 12, 20, [50, 110, 230, 255]);
  fillRect(image, 90, 7, 16, 23, [200, 90, 210, 255]);
  // Add a faint alpha pixel inside cell 1
  const faint = (10 * image.width + 50) * 4;
  image.data.set([120, 130, 140, 8], faint);
  return image;
}

describe('buildCellMask and inspectBinaryMask', () => {
  it('produces an exact binary PNG mask with strip dimensions, white only inside the selected cell, and zero antialiasing', () => {
    const box = BOXES[1];
    const mask = buildCellMask(120, 40, box);
    expect(mask.width).toBe(120);
    expect(mask.height).toBe(40);

    const inspection = inspectBinaryMask(mask);
    expect(inspection).toEqual({
      width: 120,
      height: 40,
      whitePixels: box.w * box.h,
      blackPixels: 120 * 40 - box.w * box.h,
      invalidPixels: 0,
      isBinary: true,
      whiteBounds: box,
      isExactRectangle: true,
    });

    // Independent PNG decode via pngjs verifies lossless binary output
    const encoded = encodePng(mask);
    const decoded = PNG.sync.read(Buffer.from(encoded));
    expect(decoded.width).toBe(120);
    expect(decoded.height).toBe(40);
    const unique = new Set<string>();
    for (let y = 0; y < decoded.height; y += 1) {
      for (let x = 0; x < decoded.width; x += 1) {
        const i = (y * decoded.width + x) * 4;
        const rgba = `${decoded.data[i]},${decoded.data[i + 1]},${decoded.data[i + 2]},${decoded.data[i + 3]}`;
        unique.add(rgba);
        const inside = x >= box.x && x < box.x + box.w && y >= box.y && y < box.y + box.h;
        expect(rgba).toBe(inside ? '255,255,255,255' : '0,0,0,255');
      }
    }
    expect([...unique].sort()).toEqual(['0,0,0,255', '255,255,255,255']);
  });

  it('rejects out-of-bounds or non-integer rectangles', () => {
    expect(() => buildCellMask(120, 40, { x: -1, y: 0, w: 10, h: 10 })).toThrow(RangeError);
    expect(() => buildCellMask(120, 40, { x: 115, y: 0, w: 10, h: 10 })).toThrow(RangeError);
    expect(() => buildCellMask(120, 40, { x: 0, y: 0, w: 0, h: 10 })).toThrow(RangeError);
    expect(() => buildCellMask(120, 40, { x: 1.5, y: 0, w: 10, h: 10 })).toThrow(RangeError);
  });

  it('detects antialiased or non-binary pixels in inspectBinaryMask', () => {
    const mask = buildCellMask(16, 16, { x: 4, y: 4, w: 6, h: 6 });
    mask.data[0] = 128;
    mask.data[1] = 128;
    mask.data[2] = 128;
    mask.data[3] = 255;
    const inspection = inspectBinaryMask(mask);
    expect(inspection.isBinary).toBe(false);
    expect(inspection.invalidPixels).toBe(1);
    expect(inspection.isExactRectangle).toBe(false);
  });
});

describe('applyCellPatch and applyLocalCellEdit', () => {
  it('restricts full-strip patches strictly to the selected cell so outside pixels stay byte-identical', async () => {
    const original = fourFrameStrip();
    const beforeHashes = await Promise.all(BOXES.map((box) => rgbaHash(cropImage(original, box))));

    // Candidate modifies EVERY pixel across the entire strip
    const candidate = blank(original.width, original.height);
    fillRect(candidate, 0, 0, original.width, original.height, [99, 88, 77, 255]);

    const patched = applyCellPatch(original, candidate, BOXES[1]);
    // Original must never be mutated in place
    expect(await rgbaHash(cropImage(original, BOXES[1]))).toBe(beforeHashes[1]);

    const afterHashes = await Promise.all(BOXES.map((box) => rgbaHash(cropImage(patched, box))));
    expect(afterHashes[0]).toBe(beforeHashes[0]);
    expect(afterHashes[1]).not.toBe(beforeHashes[1]);
    expect(afterHashes[2]).toBe(beforeHashes[2]);
    expect(afterHashes[3]).toBe(beforeHashes[3]);

    // Check every single pixel outside BOXES[1] is byte-identical
    for (let y = 0; y < original.height; y += 1) {
      for (let x = 0; x < original.width; x += 1) {
        const inside = x >= BOXES[1].x && x < BOXES[1].x + BOXES[1].w && y >= BOXES[1].y && y < BOXES[1].y + BOXES[1].h;
        const i = (y * original.width + x) * 4;
        if (inside) {
          expect([...patched.data.subarray(i, i + 4)]).toEqual([99, 88, 77, 255]);
        } else {
          expect([...patched.data.subarray(i, i + 4)]).toEqual([...original.data.subarray(i, i + 4)]);
        }
      }
    }
  });

  it('accepts cell-sized patches and rejects mismatched sizes unless allowResize is true', async () => {
    const original = fourFrameStrip();
    const cellPatch = blank(BOXES[2].w, BOXES[2].h);
    fillRect(cellPatch, 1, 1, 6, 6, [10, 240, 190, 255]);
    const patched = applyCellPatch(original, cellPatch, BOXES[2]);
    expect(await rgbaHash(cropImage(patched, BOXES[2]))).toBe(await rgbaHash(cellPatch));
    expect(await rgbaHash(cropImage(patched, BOXES[0]))).toBe(await rgbaHash(cropImage(original, BOXES[0])));

    const wrong = blank(60, 20);
    expect(() => applyCellPatch(original, wrong, BOXES[2])).toThrow(RangeError);
    const resized = applyCellPatch(original, wrong, BOXES[2], { allowResize: true });
    expect(await rgbaHash(cropImage(resized, BOXES[0]))).toBe(await rgbaHash(cropImage(original, BOXES[0])));
  });

  it('applies flip-h, shift, and clean-alpha strictly inside the selected cell', async () => {
    const original = fourFrameStrip();
    const before = await Promise.all(BOXES.map((box) => rgbaHash(cropImage(original, box))));

    const flipped = applyLocalCellEdit(original, BOXES[1], { kind: 'flip-h' });
    const flippedTwice = applyLocalCellEdit(flipped, BOXES[1], { kind: 'flip-h' });
    expect(await rgbaHash(cropImage(flipped, BOXES[1]))).not.toBe(before[1]);
    expect(await rgbaHash(cropImage(flippedTwice, BOXES[1]))).toBe(before[1]);
    for (const other of [0, 2, 3]) {
      expect(await rgbaHash(cropImage(flipped, BOXES[other]!))).toBe(before[other]);
    }

    const shifted = applyLocalCellEdit(original, BOXES[1], { kind: 'shift', dx: 2, dy: -1 });
    expect(await rgbaHash(cropImage(shifted, BOXES[1]))).not.toBe(before[1]);
    for (const other of [0, 2, 3]) {
      expect(await rgbaHash(cropImage(shifted, BOXES[other]!))).toBe(before[other]);
    }

    const cleaned = applyLocalCellEdit(original, BOXES[1], { kind: 'clean-alpha' });
    const faintIdx = (10 * cleaned.width + 50) * 4;
    expect([...cleaned.data.subarray(faintIdx, faintIdx + 4)]).toEqual([0, 0, 0, 0]);
    for (const other of [0, 2, 3]) {
      expect(await rgbaHash(cropImage(cleaned, BOXES[other]!))).toBe(before[other]);
    }
  });
});

describe('alignSingleFrame', () => {
  it('produces byte-identical output to alignFrames for the same scale and shared cell', async () => {
    const strip = fourFrameStrip();
    const frames = BOXES.map((box) => cropImage(strip, box));
    const full = alignFrames(frames, { anchorHeight: 24 });
    const single = alignSingleFrame(frames[1]!, { scale: full.scale, cell: full.cell, settings: full.settings });
    expect(single.fits).toBe(true);
    expect(single.baselineY).toBe(full.baselineY);
    expect(await rgbaHash(single.frame.image)).toBe(await rgbaHash(full.frames[1]!.image));
  });
});
