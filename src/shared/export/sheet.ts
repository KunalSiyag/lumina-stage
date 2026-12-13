import { createImage, pasteImage, type RgbaImage } from '../image/rgba';
import { encodePng } from './png';
import { assertClips } from './validate';
import type { ExportClip } from './types';

export interface SheetOptions {
  /** Cells per row; the default is 4. A sheet never has more columns than frames. */
  columns?: number;
}

export interface SheetFrame {
  /** Position in the whole sheet, row-major. */
  index: number;
  /** `<clip>_<n>`, with n counting from 0 inside the clip. */
  name: string;
  clip: string;
  clipIndex: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface SheetClip {
  name: string;
  fps: number;
  loop: boolean;
  /** Inclusive global frame indexes. */
  from: number;
  to: number;
}

export interface SheetLayout {
  columns: number;
  rows: number;
  cellW: number;
  cellH: number;
  width: number;
  height: number;
  frames: SheetFrame[];
  clips: SheetClip[];
}

export const DEFAULT_COLUMNS = 4;

/** Frames of all clips, in clip order, on a uniform grid that fills left to right and top to bottom. */
export function layoutSheet(clips: readonly ExportClip[], options: SheetOptions = {}): SheetLayout {
  const requested = options.columns ?? DEFAULT_COLUMNS;
  if (!Number.isInteger(requested) || requested < 1) throw new RangeError(`Columns must be a positive whole number, got ${String(requested)}.`);
  assertClips(clips);

  const first = clips[0]!.frames[0]!;
  const cellW = first.width;
  const cellH = first.height;
  const total = clips.reduce((sum, clip) => sum + clip.frames.length, 0);
  const columns = Math.min(requested, total);
  const rows = Math.ceil(total / columns);

  const frames: SheetFrame[] = [];
  const sheetClips: SheetClip[] = [];
  clips.forEach((clip, clipIndex) => {
    const from = frames.length;
    clip.frames.forEach((_, n) => {
      const index = frames.length;
      frames.push({
        index,
        name: `${clip.name}_${n}`,
        clip: clip.name,
        clipIndex,
        x: (index % columns) * cellW,
        y: Math.floor(index / columns) * cellH,
        w: cellW,
        h: cellH,
      });
    });
    sheetClips.push({ name: clip.name, fps: clip.fps, loop: clip.loop, from, to: frames.length - 1 });
  });

  return { columns, rows, cellW, cellH, width: columns * cellW, height: rows * cellH, frames, clips: sheetClips };
}

export function buildSheet(clips: readonly ExportClip[], options: SheetOptions = {}): { image: RgbaImage; layout: SheetLayout } {
  const layout = layoutSheet(clips, options);
  const image = createImage(layout.width, layout.height);
  const frames = clips.flatMap((clip) => clip.frames);
  layout.frames.forEach((cell, i) => pasteImage(image, frames[i]!, cell.x, cell.y));
  return { image, layout };
}

export function encodeSheet(clips: readonly ExportClip[], options: SheetOptions = {}): { png: Uint8Array<ArrayBuffer>; image: RgbaImage; layout: SheetLayout } {
  const { image, layout } = buildSheet(clips, options);
  return { png: encodePng(image), image, layout };
}
