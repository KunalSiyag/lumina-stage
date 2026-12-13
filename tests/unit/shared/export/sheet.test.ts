import { PNG } from 'pngjs';
import { describe, expect, it } from 'vitest';
import { encodePng } from '../../../../src/shared/export/png';
import { buildSheet, encodeSheet, layoutSheet } from '../../../../src/shared/export/sheet';
import type { ExportClip } from '../../../../src/shared/export/types';
import { standardClips, fixtureFrame, CELL } from '../../../fixtures/sprite-fixture';
import { blank } from '../../../fixtures/synthetic';
import { writeEvidence } from '../../../fixtures/evidence';

function cellPixels(png: PNG, index: number, columns: number): Uint8Array {
  const out = new Uint8Array(CELL * CELL * 4);
  const x0 = (index % columns) * CELL;
  const y0 = Math.floor(index / columns) * CELL;
  for (let y = 0; y < CELL; y += 1) {
    const from = ((y0 + y) * png.width + x0) * 4;
    out.set(png.data.subarray(from, from + CELL * 4), y * CELL * 4);
  }
  return out;
}

describe('uniform-grid PNG sheet (VAL-EXPORT-001)', () => {
  const clips = standardClips();
  const frames = clips.flatMap((clip) => clip.frames);

  it('lays ten 64x64 frames out on a 256x192 grid, left to right and top to bottom', () => {
    const layout = layoutSheet(clips, { columns: 4 });
    expect(layout).toMatchObject({ columns: 4, rows: 3, cellW: 64, cellH: 64, width: 256, height: 192 });
    expect(layout.frames).toHaveLength(10);
    layout.frames.forEach((frame, i) => {
      expect(frame).toMatchObject({ index: i, x: (i % 4) * 64, y: Math.floor(i / 4) * 64, w: 64, h: 64 });
    });
    expect(layout.frames.map((f) => f.name)).toEqual([
      'idle_0', 'idle_1', 'idle_2', 'idle_3', 'run_0', 'run_1', 'run_2', 'run_3', 'run_4', 'run_5',
    ]);
  });

  it('defaults to four columns', () => {
    expect(layoutSheet(clips)).toMatchObject({ columns: 4, rows: 3, width: 256, height: 192 });
  });

  it('writes a PNG that pngjs reads as 256x192 with every cell pixel equal to its source frame', () => {
    const { png: bytes } = encodeSheet(clips, { columns: 4 });
    const file = writeEvidence('hero-sheet.png', bytes);
    const decoded = PNG.sync.read(Buffer.from(bytes));
    expect([decoded.width, decoded.height]).toEqual([256, 192]);

    const mismatches: number[] = [];
    frames.forEach((frame, i) => {
      const cell = cellPixels(decoded, i, 4);
      let wrong = 0;
      for (let b = 0; b < cell.length; b += 1) if (cell[b] !== frame.data[b]) wrong += 1;
      mismatches.push(wrong);
    });
    console.log('sheet file', file, 'size', decoded.width + 'x' + decoded.height, 'per-cell mismatching bytes', mismatches.join(','));
    expect(mismatches).toEqual(new Array(10).fill(0));

    for (const index of [10, 11]) {
      const cell = cellPixels(decoded, index, 4);
      expect(cell.every((value) => value === 0)).toBe(true);
    }
  });

  it('is an 8-bit RGBA PNG whose pixels keep the colour of fully transparent pixels', () => {
    const { png: bytes } = encodeSheet(clips);
    expect(Array.from(bytes.subarray(0, 8))).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(bytes[24]).toBe(8);
    expect(bytes[25]).toBe(6);
    const decoded = PNG.sync.read(Buffer.from(bytes));
    const o = (3 * decoded.width + 3) * 4;
    expect(Array.from(decoded.data.subarray(o, o + 4))).toEqual([255, 17, 99, 0]);
  });

  it('buildSheet returns the same pixels the PNG holds', () => {
    const { image, layout } = buildSheet(clips, { columns: 4 });
    expect([image.width, image.height]).toEqual([layout.width, layout.height]);
    const decoded = PNG.sync.read(Buffer.from(encodePng(image)));
    expect(Buffer.from(image.data).equals(decoded.data)).toBe(true);
  });

  it('honours another column count and never uses more columns than frames', () => {
    expect(layoutSheet(clips, { columns: 5 })).toMatchObject({ columns: 5, rows: 2, width: 320, height: 128 });
    expect(layoutSheet(clips, { columns: 20 })).toMatchObject({ columns: 10, rows: 1, width: 640, height: 64 });
    const one: ExportClip[] = [{ name: 'jump', fps: 12, loop: false, frames: [fixtureFrame(0)] }];
    expect(layoutSheet(one)).toMatchObject({ columns: 1, rows: 1, width: 64, height: 64 });
  });

  it('is deterministic', () => {
    const first = encodeSheet(clips).png;
    const second = encodeSheet(standardClips()).png;
    expect(Buffer.from(first).equals(Buffer.from(second))).toBe(true);
  });

  it('refuses frames of different sizes, empty input, bad column counts and unusable clip names', () => {
    const odd: ExportClip[] = [{ name: 'a', fps: 8, loop: true, frames: [fixtureFrame(0), blank(32, 64)] }];
    expect(() => layoutSheet(odd)).toThrow(/same size/i);
    expect(() => layoutSheet([])).toThrow(/at least one clip/i);
    expect(() => layoutSheet([{ name: 'a', fps: 8, loop: true, frames: [] }])).toThrow(/no frames/i);
    expect(() => layoutSheet(clips, { columns: 0 })).toThrow(RangeError);
    expect(() => layoutSheet(clips, { columns: 2.5 })).toThrow(RangeError);
    const duplicate = [clips[0]!, { ...clips[1]!, name: 'idle' }];
    expect(() => layoutSheet(duplicate)).toThrow(/duplicate/i);
    for (const name of ['', '  ', 'a/b', 'a\\b', '..', 'x:y']) {
      expect(() => layoutSheet([{ ...clips[0]!, name }])).toThrow(/clip name/i);
    }
    expect(() => layoutSheet([{ ...clips[0]!, fps: 0 }])).toThrow(/fps/i);
    expect(() => layoutSheet([{ ...clips[0]!, fps: 61 }])).toThrow(/fps/i);
  });

  it('does not touch the input frames', () => {
    const before = clips.map((c) => c.frames.map((f) => Buffer.from(f.data).toString('base64')));
    encodeSheet(clips);
    const after = clips.map((c) => c.frames.map((f) => Buffer.from(f.data).toString('base64')));
    expect(after).toEqual(before);
  });
});
