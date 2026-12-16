/** Pure painter grid math: canvas-pixel points to grid cells, shared by the page and the store. */

/** Position in painter-canvas pixels. */
export interface PainterPoint {
  x: number;
  y: number;
}

/** Grid cell indices. */
export interface CellCoord {
  x: number;
  y: number;
}

/** The painter grid is a fixed field; its cell size follows the composed tile size. */
export const PAINTER_COLS = 20;
export const PAINTER_ROWS = 12;

/** Bounded input log, so a validator can see every paint the app applied. */
export const PAINTER_LOG_LIMIT = 128;

/** Cell under one canvas-pixel point, or null when the point lies outside the grid. */
export function cellAt(point: PainterPoint, cols: number, rows: number, tileSize: number): CellCoord | null {
  if (tileSize <= 0) return null;
  const x = Math.floor(point.x / tileSize);
  const y = Math.floor(point.y / tileSize);
  if (x < 0 || y < 0 || x >= cols || y >= rows) return null;
  return { x, y };
}

/**
 * Every distinct cell the segment `from` -> `to` passes through, in traversal order. The segment is
 * sampled every half tile, so a drag that jumps across a cell between two pointer events still
 * paints every cell it traversed; samples outside the grid are dropped.
 */
export function cellsAlong(from: PainterPoint, to: PainterPoint, cols: number, rows: number, tileSize: number): CellCoord[] {
  const cells: CellCoord[] = [];
  const seen = new Set<string>();
  const push = (cell: CellCoord | null) => {
    if (!cell) return;
    const key = `${cell.x},${cell.y}`;
    if (seen.has(key)) return;
    seen.add(key);
    cells.push(cell);
  };
  const distance = Math.hypot(to.x - from.x, to.y - from.y);
  const stride = Math.max(1, tileSize / 2);
  const steps = Math.max(1, Math.ceil(distance / stride));
  for (let step = 0; step <= steps; step += 1) {
    const t = step / steps;
    push(cellAt({ x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t }, cols, rows, tileSize));
  }
  return cells;
}
