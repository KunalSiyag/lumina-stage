import path from 'node:path';
import { unzipSync } from 'fflate';
import { PNG } from 'pngjs';
import { describe, expect, it } from 'vitest';
import { runExport } from '../../../../src/shared/export/files';
import type { ExportClip } from '../../../../src/shared/export/types';
import { alignClips } from '../../../../src/shared/pipeline/align';
import { sliceFrames } from '../../../../src/shared/pipeline/slice';
import { parseApng } from '../../../fixtures/apng-decode';
import { parseGif } from '../../../fixtures/gif-decode';
import { readPng } from '../../../fixtures/synthetic';

/**
 * The exporters on real art: the committed fox strips go through the slicer and aligner, and the six artifacts come out
 * decodable by code that is not the writer. Real anti-aliased edges and thousands of colours exercise paths the synthetic
 * fixture does not (quantized GIF, larger zlib streams).
 */
describe('exports of the demo fox clips (slice, align, then every writer)', () => {
  const demo = (name: string) => readPng(path.resolve(__dirname, '../../../../public/demo', name));
  const idle = sliceFrames(demo('fox-strip-idle.png'), { requested: 4 }).frames;
  const walk = sliceFrames(demo('fox-strip-walk.png'), { requested: 4 }).frames;
  const [alignedIdle, alignedWalk] = alignClips([idle, walk], { anchorHeight: 96 });
  const clips: ExportClip[] = [
    { name: 'idle', fps: 8, loop: true, frames: alignedIdle!.frames.map((f) => f.image) },
    { name: 'walk', fps: 12, loop: true, frames: alignedWalk!.frames.map((f) => f.image) },
  ];
  const { w: cellW, h: cellH } = alignedIdle!.cell;
  const frames = clips.flatMap((clip) => clip.frames);

  it('starts from eight real frames in one shared cell', () => {
    expect(frames).toHaveLength(8);
    expect(frames.every((f) => f.width === cellW && f.height === cellH)).toBe(true);
    expect(cellW % 16).toBe(0);
    expect(cellH % 16).toBe(0);
  });

  it('sheet: every cell equals its frame', () => {
    const decoded = PNG.sync.read(Buffer.from(runExport({ kind: 'sheet', clips, baseName: 'fox' }).bytes));
    expect([decoded.width, decoded.height]).toEqual([4 * cellW, 2 * cellH]);
    frames.forEach((frame, i) => {
      const x0 = (i % 4) * cellW;
      const y0 = Math.floor(i / 4) * cellH;
      let wrong = 0;
      for (let y = 0; y < cellH; y += 1) {
        for (let b = 0; b < cellW * 4; b += 1) {
          if (decoded.data[((y0 + y) * decoded.width + x0) * 4 + b] !== frame.data[y * cellW * 4 + b]) wrong += 1;
        }
      }
      expect(wrong, 'cell ' + i).toBe(0);
    });
  });

  it('zip: eight entries named after the frames, each reading back as the frame', () => {
    const entries = unzipSync(runExport({ kind: 'zip', clips, baseName: 'fox' }).bytes);
    expect(Object.keys(entries)).toEqual(['idle_0.png', 'idle_1.png', 'idle_2.png', 'idle_3.png', 'walk_0.png', 'walk_1.png', 'walk_2.png', 'walk_3.png']);
    Object.values(entries).forEach((bytes, i) => {
      expect(Buffer.from(PNG.sync.read(Buffer.from(bytes)).data).equals(Buffer.from(frames[i]!.data))).toBe(true);
    });
  });

  it('json files describe the same eight frames', () => {
    const atlas = JSON.parse(new TextDecoder().decode(runExport({ kind: 'texturepacker', clips, baseName: 'fox' }).bytes)) as {
      frames: Record<string, { frame: { w: number; h: number } }>;
      animations: Record<string, string[]>;
    };
    expect(Object.keys(atlas.frames)).toHaveLength(8);
    expect(atlas.animations.walk).toEqual(['walk_0', 'walk_1', 'walk_2', 'walk_3']);
    expect(atlas.frames.idle_0!.frame).toMatchObject({ w: cellW, h: cellH });
    const ase = JSON.parse(new TextDecoder().decode(runExport({ kind: 'aseprite', clips, baseName: 'fox' }).bytes)) as {
      frames: Record<string, { duration: number }>;
      meta: { frameTags: { name: string; from: number; to: number }[] };
    };
    expect(ase.meta.frameTags.map((t) => [t.name, t.from, t.to])).toEqual([['idle', 0, 3], ['walk', 4, 7]]);
    expect([ase.frames['0']!.duration, ase.frames['4']!.duration]).toEqual([125, 83]);
  });

  it('gif: four frames, 8 cs delays, binary alpha, one global palette, colours close to the source', () => {
    const gif = parseGif(runExport({ kind: 'gif', clip: clips[1]!, baseName: 'fox' }).bytes);
    expect(gif.imageCount).toBe(4);
    expect(gif.frames.map((f) => f.delayCs)).toEqual([8, 8, 8, 8]);
    expect(gif.frames.some((f) => f.hasLocalPalette)).toBe(false);
    expect(gif.loopCount).toBe(0);
    gif.frames.forEach((frame, i) => {
      const source = clips[1]!.frames[i]!;
      let colourError = 0;
      let solid = 0;
      for (let p = 0; p < source.width * source.height; p += 1) {
        const expectedSolid = source.data[p * 4 + 3]! >= 128;
        expect(frame.rgba[p * 4 + 3]).toBe(expectedSolid ? 255 : 0);
        if (!expectedSolid) continue;
        solid += 1;
        for (let c = 0; c < 3; c += 1) colourError += Math.abs(frame.rgba[p * 4 + c]! - source.data[p * 4 + c]!);
      }
      expect(solid).toBeGreaterThan(0);
      expect(colourError / (solid * 3), 'frame ' + i).toBeLessThan(12);
    });
  });

  it('apng: lossless on real anti-aliased art, exact 1/12 s delays', () => {
    const info = parseApng(runExport({ kind: 'apng', clip: clips[1]!, baseName: 'fox' }).bytes);
    expect(info.numFrames).toBe(4);
    expect(info.frames.map((f) => [f.delayNum, f.delayDen])).toEqual(new Array(4).fill([1, 12]));
    info.frames.forEach((decoded, i) => {
      const source = clips[1]!.frames[i]!;
      let wrong = 0;
      for (let b = 0; b < source.data.length; b += 1) if (decoded.canvas[b] !== source.data[b]) wrong += 1;
      expect(wrong, 'frame ' + i).toBe(0);
    });
  });
});
