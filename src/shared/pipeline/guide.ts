import { createImage, type Box, type RgbaImage } from '../image/rgba';
import { MAX_STRIP_FRAMES, MIN_STRIP_FRAMES, stripAspectRatio } from '../gemini/requests';

/** The guide spans the 2K long edge, so a cell is drawn at about the size the model should draw a frame. */
export const GUIDE_WIDTH = 2048;
export const GUIDE_DIVIDER_WIDTH = 4;
export const GUIDE_GROUND_WIDTH = 4;
/** The ground line sits this share of the way down, leaving headroom for tall poses. */
export const GUIDE_GROUND_SHARE = 0.86;

type Rgba = readonly [number, number, number, number];

/** Opaque on purpose: it is a picture of a layout, not a character, and must never be mistaken for one. */
export const GUIDE_COLORS = {
  cellA: [236, 239, 244, 255] as Rgba,
  cellB: [222, 227, 236, 255] as Rgba,
  divider: [91, 101, 119, 255] as Rgba,
  ground: [225, 29, 72, 255] as Rgba,
} as const;

export interface LayoutGuide {
  image: RgbaImage;
  frameCount: number;
  /** The aspect ratio the strip request asks for; the guide has exactly this shape. */
  aspectRatio: '4:1' | '8:1';
  /** One rectangle per frame, left to right. Widths differ by at most 1 px when the count does not divide the width. */
  cells: Box[];
  /** Centre column of each divider between two cells (frameCount - 1 of them). */
  dividerXs: number[];
  /** First row of the single ground line; it spans the whole width and so every cell. */
  groundY: number;
  groundWidth: number;
  dividerWidth: number;
}

function fill(image: RgbaImage, x0: number, y0: number, x1: number, y1: number, color: Rgba): void {
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) image.data.set(color, (y * image.width + x) * 4);
  }
}

/**
 * Draws the layout reference sent with a strip request: `frameCount` equal cells in one row with alternating
 * tints and thin dividers, and one ground line across all of them. It carries no text and no figure.
 */
export function drawLayoutGuide(frameCount: number): LayoutGuide {
  if (!Number.isInteger(frameCount) || frameCount < MIN_STRIP_FRAMES || frameCount > MAX_STRIP_FRAMES) {
    throw new RangeError(`A layout guide holds ${MIN_STRIP_FRAMES} to ${MAX_STRIP_FRAMES} cells, got ${frameCount}.`);
  }
  const aspectRatio = stripAspectRatio(frameCount);
  const height = GUIDE_WIDTH / (aspectRatio === '4:1' ? 4 : 8);
  const image = createImage(GUIDE_WIDTH, height);

  const edges = Array.from({ length: frameCount + 1 }, (_, i) => Math.round((i * GUIDE_WIDTH) / frameCount));
  const cells = edges.slice(0, -1).map((x, i) => ({ x, y: 0, w: edges[i + 1]! - x, h: height }));
  cells.forEach((cell, i) => fill(image, cell.x, 0, cell.x + cell.w, height, i % 2 === 0 ? GUIDE_COLORS.cellA : GUIDE_COLORS.cellB));

  const dividerXs = edges.slice(1, -1);
  const half = GUIDE_DIVIDER_WIDTH / 2;
  for (const x of dividerXs) fill(image, x - half, 0, x + half, height, GUIDE_COLORS.divider);

  const groundY = Math.round(height * GUIDE_GROUND_SHARE);
  fill(image, 0, groundY, GUIDE_WIDTH, groundY + GUIDE_GROUND_WIDTH, GUIDE_COLORS.ground);

  return { image, frameCount, aspectRatio, cells, dividerXs, groundY, groundWidth: GUIDE_GROUND_WIDTH, dividerWidth: GUIDE_DIVIDER_WIDTH };
}
