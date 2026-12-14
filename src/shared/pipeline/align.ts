import { resizeRgba } from '../image/resize';
import { createImage, cropImage, pasteImage, type Box, type RgbaImage } from '../image/rgba';
import type { HorizontalMode, ScaleReference } from '../store/types';
import { alphaBounds, alphaCentroidX } from './alpha';

/** Cell width and height are rounded up to a multiple of this, so pixel grids of 2, 4, 8 and 16 divide a cell exactly. */
export const CELL_MULTIPLE = 16;

export interface AlignSettings {
  /** Which horizontal reference lands on the cell's centre column. */
  horizontal: HorizontalMode;
  /** Which height of the clip maps to the anchor's visible height; `none` keeps the source scale. */
  scaleReference: ScaleReference;
  /** Least empty margin, in pixels, above and beside the content. The feet are placed by `baselineOffset` alone. */
  padding: number;
  /** Empty pixel rows between the feet and the bottom of the cell. */
  baselineOffset: number;
}

export const DEFAULT_ALIGN_SETTINGS: AlignSettings = {
  horizontal: 'box-center',
  scaleReference: 'median',
  padding: 0,
  baselineOffset: 0,
};

export interface CellSize {
  w: number;
  h: number;
}

export interface AlignOptions {
  /** Visible height of the anchor figure in pixels; the clip is scaled so its reference height becomes this. */
  anchorHeight: number;
  settings?: Partial<AlignSettings>;
  /** A cell the project already uses. It is kept as it is and grows only when the content does not fit. */
  cell?: CellSize | null;
}

export interface AlignedFrame {
  /** Always exactly the cell size. */
  image: RgbaImage;
  /** True when the source frame had no visible pixel, or none was left after scaling. */
  empty: boolean;
  /** Visible height of the source frame (rows from the first to the last pixel with alpha >= 16). */
  sourceHeight: number;
  /** Visible height after scaling. */
  outputHeight: number;
  /** Row of the lowest visible pixel in `image`; -1 for an empty frame. */
  footY: number;
  /** Visible extent inside the cell; null for an empty frame. */
  outputBounds: Box | null;
}

export interface AlignResult {
  /** The single factor applied to every frame of the clip. */
  scale: number;
  /** The clip height that was mapped to the anchor height. */
  referenceHeight: number;
  cell: CellSize;
  /** Normalised pivot inside the cell: bottom-centre. */
  pivot: { x: number; y: number };
  pivotPx: { x: number; y: number };
  /** Row of the cell on which every frame's lowest visible pixel sits. */
  baselineY: number;
  /** True when a provided cell was too small for the content and had to grow. */
  grewCell: boolean;
  settings: AlignSettings;
  frames: AlignedFrame[];
}

const PIVOT = { x: 0.5, y: 1 } as const;

export function roundUpToMultiple(value: number, multiple: number = CELL_MULTIPLE): number {
  return Math.max(multiple, Math.ceil(value / multiple) * multiple);
}

function resolveSettings(partial: Partial<AlignSettings> | undefined): AlignSettings {
  const settings: AlignSettings = { ...DEFAULT_ALIGN_SETTINGS };
  if (partial) {
    for (const key of ['horizontal', 'scaleReference', 'padding', 'baselineOffset'] as const) {
      if (partial[key] !== undefined) Object.assign(settings, { [key]: partial[key] });
    }
  }
  if (settings.horizontal !== 'box-center' && settings.horizontal !== 'alpha-centroid') {
    throw new RangeError(`Unknown horizontal alignment "${String(settings.horizontal)}".`);
  }
  if (settings.scaleReference !== 'median' && settings.scaleReference !== 'max' && settings.scaleReference !== 'none') {
    throw new RangeError(`Unknown scale reference "${String(settings.scaleReference)}".`);
  }
  for (const key of ['padding', 'baselineOffset'] as const) {
    if (!Number.isInteger(settings[key]) || settings[key] < 0) {
      throw new RangeError(`${key} must be a whole number of pixels, 0 or more, got ${settings[key]}.`);
    }
  }
  return settings;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

interface Prepared {
  sourceHeight: number;
  /** The scaled figure cropped to its visible extent; null when nothing visible is left. */
  content: RgbaImage | null;
  /** Alpha-weighted centre column of `content`, in pixels from its left edge. */
  centroidX: number;
}

interface PreparedClip {
  scale: number;
  referenceHeight: number;
  items: Prepared[];
}

function prepareClip(frames: readonly RgbaImage[], anchorHeight: number, settings: AlignSettings, label: string): PreparedClip {
  if (frames.length === 0) throw new RangeError(`${label} has no frames to align.`);
  const sources = frames.map((frame) => ({ frame, bounds: alphaBounds(frame) }));
  const heights = sources.flatMap(({ bounds }) => (bounds ? [bounds.h] : []));
  if (heights.length === 0) throw new RangeError(`${label} has no visible pixels (alpha 16 or more) in any frame, so there is nothing to align.`);

  const referenceHeight = settings.scaleReference === 'max' ? Math.max(...heights) : median(heights);
  const scale = settings.scaleReference === 'none' ? 1 : anchorHeight / referenceHeight;

  const items = sources.map(({ frame, bounds }): Prepared => {
    if (!bounds) return { sourceHeight: 0, content: null, centroidX: 0 };
    const crop = cropImage(frame, bounds);
    const scaled = resizeRgba(crop, Math.max(1, Math.round(bounds.w * scale)), Math.max(1, Math.round(bounds.h * scale)));
    // Measure after resampling: the foot row and the centre are those of the pixels that really come out.
    const visible = alphaBounds(scaled);
    if (!visible) return { sourceHeight: bounds.h, content: null, centroidX: 0 };
    const content = cropImage(scaled, visible);
    return { sourceHeight: bounds.h, content, centroidX: alphaCentroidX(content) ?? content.width / 2 };
  });
  if (items.every((item) => item.content === null)) {
    throw new RangeError(`${label} has no visible pixels left after scaling, so there is nothing to align.`);
  }
  return { scale, referenceHeight, items };
}

function contentLeft(mode: HorizontalMode, cellWidth: number, item: Prepared & { content: RgbaImage }): number {
  return mode === 'box-center' ? Math.floor((cellWidth - item.content.width) / 2) : Math.round(cellWidth / 2 - item.centroidX);
}

function fitsWidth(clips: PreparedClip[], settings: AlignSettings, cellWidth: number): boolean {
  return clips.every((clip) =>
    clip.items.every((item) => {
      if (!item.content) return true;
      const left = contentLeft(settings.horizontal, cellWidth, { ...item, content: item.content });
      return left >= settings.padding && left + item.content.width <= cellWidth - settings.padding;
    }),
  );
}

function requiredCell(clips: PreparedClip[], settings: AlignSettings): CellSize {
  let tallest = 0;
  let half = 0;
  let widest = 0;
  for (const clip of clips) {
    for (const { content, centroidX } of clip.items) {
      if (!content) continue;
      tallest = Math.max(tallest, content.height);
      widest = Math.max(widest, content.width);
      half = Math.max(half, centroidX, content.width - centroidX);
    }
  }
  const innerWidth = settings.horizontal === 'box-center' ? widest : Math.ceil(2 * half);
  return {
    w: roundUpToMultiple(innerWidth + 2 * settings.padding),
    h: roundUpToMultiple(tallest + settings.padding + settings.baselineOffset),
  };
}

function checkCell(cell: CellSize): void {
  if (!Number.isInteger(cell.w) || !Number.isInteger(cell.h) || cell.w < 1 || cell.h < 1) {
    throw new RangeError(`The cell must be a whole-pixel size, got ${cell.w}x${cell.h}.`);
  }
}

/**
 * Aligns several clips onto one shared cell, which is what lets them share a sheet. Each clip gets its own
 * strip-wide scale (reference height of that clip over the anchor), every frame sits on the same baseline and
 * the same centre column, and the cell is the smallest multiple of 16 that holds every clip.
 */
export function alignClips(clips: ReadonlyArray<readonly RgbaImage[]>, options: AlignOptions): AlignResult[] {
  const settings = resolveSettings(options.settings);
  if (settings.scaleReference !== 'none' && !(Number.isFinite(options.anchorHeight) && options.anchorHeight > 0)) {
    throw new RangeError(`The anchor height must be above 0, got ${options.anchorHeight}.`);
  }
  if (clips.length === 0) throw new RangeError('There are no clips to align.');
  if (options.cell) checkCell(options.cell);

  const prepared = clips.map((frames, index) => prepareClip(frames, options.anchorHeight, settings, clips.length === 1 ? 'The clip' : `Clip ${index + 1}`));

  const required = requiredCell(prepared, settings);
  const provided = options.cell ?? null;
  const cell: CellSize = provided ? { w: Math.max(provided.w, required.w), h: Math.max(provided.h, required.h) } : { ...required };
  // Rounding to whole pixels can leave a one-pixel misfit at the edge; widen by whole steps until it holds.
  while (!fitsWidth(prepared, settings, cell.w)) cell.w += CELL_MULTIPLE;
  const grewCell = provided !== null && (cell.w !== provided.w || cell.h !== provided.h);

  const baselineY = cell.h - 1 - settings.baselineOffset;
  return prepared.map((clip): AlignResult => ({
    scale: clip.scale,
    referenceHeight: clip.referenceHeight,
    cell: { ...cell },
    pivot: { ...PIVOT },
    pivotPx: { x: cell.w * PIVOT.x, y: cell.h * PIVOT.y },
    baselineY,
    grewCell,
    settings: { ...settings },
    frames: clip.items.map((item): AlignedFrame => {
      const image = createImage(cell.w, cell.h);
      const { content } = item;
      if (!content) return { image, empty: true, sourceHeight: item.sourceHeight, outputHeight: 0, footY: -1, outputBounds: null };
      const left = contentLeft(settings.horizontal, cell.w, { ...item, content });
      const top = baselineY - (content.height - 1);
      pasteImage(image, content, left, top);
      return {
        image,
        empty: false,
        sourceHeight: item.sourceHeight,
        outputHeight: content.height,
        footY: baselineY,
        outputBounds: { x: left, y: top, w: content.width, h: content.height },
      };
    }),
  }));
}

/** One clip aligned to the anchor; see `alignClips`. */
export function alignFrames(frames: readonly RgbaImage[], options: AlignOptions): AlignResult {
  return alignClips([frames], options)[0]!;
}

export interface SingleFrameAlignOptions {
  scale: number;
  cell: CellSize;
  settings?: Partial<AlignSettings>;
}

export interface SingleFrameAlignResult {
  frame: AlignedFrame;
  fits: boolean;
  baselineY: number;
}

/**
 * Aligns one edited frame using an existing clip scale and shared cell so repairing a single cell
 * does not alter the pixels of any other frame in the clip when the edited figure still fits.
 */
export function alignSingleFrame(source: RgbaImage, options: SingleFrameAlignOptions): SingleFrameAlignResult {
  const settings = resolveSettings(options.settings);
  if (!Number.isFinite(options.scale) || options.scale <= 0) {
    throw new RangeError(`The clip scale must be above 0, got ${options.scale}.`);
  }
  checkCell(options.cell);
  const { cell } = options;
  const baselineY = cell.h - 1 - settings.baselineOffset;
  const image = createImage(cell.w, cell.h);
  const bounds = alphaBounds(source);
  if (!bounds) {
    return {
      frame: { image, empty: true, sourceHeight: 0, outputHeight: 0, footY: -1, outputBounds: null },
      fits: true,
      baselineY,
    };
  }
  const crop = cropImage(source, bounds);
  const scaled = resizeRgba(
    crop,
    Math.max(1, Math.round(bounds.w * options.scale)),
    Math.max(1, Math.round(bounds.h * options.scale)),
  );
  const visible = alphaBounds(scaled);
  if (!visible) {
    return {
      frame: { image, empty: true, sourceHeight: bounds.h, outputHeight: 0, footY: -1, outputBounds: null },
      fits: true,
      baselineY,
    };
  }
  const content = cropImage(scaled, visible);
  const prepared: Prepared & { content: RgbaImage } = {
    sourceHeight: bounds.h,
    content,
    centroidX: alphaCentroidX(content) ?? content.width / 2,
  };
  const left = contentLeft(settings.horizontal, cell.w, prepared);
  const top = baselineY - (content.height - 1);
  const fits =
    left >= settings.padding &&
    left + content.width <= cell.w - settings.padding &&
    top >= settings.padding &&
    baselineY < cell.h;

  pasteImage(image, content, left, top);
  return {
    frame: {
      image,
      empty: false,
      sourceHeight: bounds.h,
      outputHeight: content.height,
      footY: baselineY,
      outputBounds: { x: left, y: top, w: content.width, h: content.height },
    },
    fits,
    baselineY,
  };
}
