/**
 * Parallax motion shared by the renderer, the page and the automation snapshot, so the numbers
 * `window.__studio.parallax` reports are exactly the ones the viewer draws.
 */

/** Largest layer shift, as a fraction of the canvas, at a full-deflection pointer. */
export const MAX_PARALLAX = 0.09;

/** Extra quad margin beyond the largest offset, so a shifted layer still covers the canvas. */
const COVERAGE_MARGIN = 1.25;

export interface PointerState {
  /** -1 at the left edge, 0 at the centre, 1 at the right edge. */
  x: number;
  /** -1 at the top edge, 0 at the centre, 1 at the bottom edge. */
  y: number;
}

/**
 * Per-layer parallax amplitude, near-to-far. Nearer bands swing more, the way nearer things do
 * when a camera pans: amplitude scales with the band's midpoint z relative to the nearest band
 * (`1/z` perspective). A map whose band midpoints are not strictly increasing and positive (a
 * constant depth map, or a scene that straddles the camera plane) cannot take meaningful ratios,
 * so it falls back to even index spacing while staying strictly decreasing.
 */
export function layerAmplitudes(bands: readonly { near: number; far: number }[]): number[] {
  const mids = bands.map((band) => (band.near + band.far) / 2);
  const increasing = mids.every((mid, index) => index === 0 || mid > mids[index - 1]!);
  const nearest = mids[0] ?? 0;
  if (!increasing || !(nearest > 0)) {
    const count = mids.length;
    return mids.map((_, index) => (MAX_PARALLAX * (count - index)) / Math.max(1, count));
  }
  return mids.map((mid, index) => (index === 0 ? MAX_PARALLAX : (MAX_PARALLAX * nearest) / mid));
}

/**
 * A layer's on-canvas offset for the current pointer, in fractions of the canvas (x to the right,
 * y downwards). The camera follows the pointer, so content slides the opposite way; the caller
 * keeps the sign, the renderer and the snapshot both take the magnitude from here. Negative zero
 * is normalised to zero so a neutral pointer reads back as exactly neutral.
 */
export function layerOffset(amp: number, pointer: PointerState): { x: number; y: number } {
  const zero = (value: number): number => (value === 0 ? 0 : value);
  return { x: zero(-pointer.x * amp), y: zero(-pointer.y * amp) };
}

/**
 * Quad half-extent scale that keeps a layer covering the whole canvas at its largest offset:
 * clip space spans 2 per axis, so the half-extent must exceed `1 + 2 * |offset|`.
 */
export function planeScale(amp: number): number {
  return 1 + 2 * COVERAGE_MARGIN * amp;
}
