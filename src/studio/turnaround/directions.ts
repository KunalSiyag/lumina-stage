import { TURNAROUND_VIEW_ORDER, type TurnaroundViewLabel } from '../../shared/gemini/requests';

/** Viewer and exported-sheet order: clockwise from the back view (N), as seen from above. Generation asks for the same order. */
export const TURNAROUND_DIRECTIONS = TURNAROUND_VIEW_ORDER;

export type TurnaroundDirection = TurnaroundViewLabel;

export const DIRECTION_NAMES: Record<TurnaroundDirection, string> = {
  N: 'North · back view',
  NE: 'North-east · back, facing right',
  E: 'East · facing right',
  SE: 'South-east · front, facing right',
  S: 'South · front view',
  SW: 'South-west · front, facing left',
  W: 'West · facing left',
  NW: 'North-west · back, facing left',
};

export function isTurnaroundDirection(label: string): label is TurnaroundDirection {
  return (TURNAROUND_DIRECTIONS as readonly string[]).includes(label);
}

export interface OrderedView<T> {
  direction: TurnaroundDirection;
  /** Position of this view in the source sheet (left to right). */
  sheetIndex: number;
  item: T;
}

/**
 * Puts views that arrive in sheet order into viewer order by their labels. `labels[i]` names `items[i]`; the
 * labels must be exactly the eight compass directions, each once, so a sheet in any order maps unambiguously.
 */
export function orderByDirection<T>(items: readonly T[], labels: readonly string[]): OrderedView<T>[] {
  if (items.length !== TURNAROUND_DIRECTIONS.length || labels.length !== TURNAROUND_DIRECTIONS.length) {
    throw new RangeError(`A turnaround needs exactly 8 views with 8 direction labels, got ${items.length} views and ${labels.length} labels.`);
  }
  const unknown = labels.filter((label) => !isTurnaroundDirection(label));
  if (unknown.length > 0) throw new RangeError(`Unknown turnaround direction label(s): ${unknown.join(', ')}.`);
  const duplicates = labels.filter((label, index) => labels.indexOf(label) !== index);
  if (duplicates.length > 0) throw new RangeError(`Turnaround direction label(s) appear twice: ${[...new Set(duplicates)].join(', ')}.`);
  return TURNAROUND_DIRECTIONS.map((direction) => {
    const sheetIndex = labels.indexOf(direction);
    return { direction, sheetIndex, item: items[sheetIndex]! };
  });
}

/** Index after moving `delta` positions around the ring of `count` views, wrapping at both ends. */
export function stepIndex(index: number, delta: number, count: number = TURNAROUND_DIRECTIONS.length): number {
  return (((index + delta) % count) + count) % count;
}

/**
 * The single step one wheel event asks for: forward (+1) for scrolling down or right, back (-1) for up or left,
 * 0 for no movement. One event never moves more than one view, whatever its size.
 */
export function wheelStep(deltaY: number, deltaX: number = 0): -1 | 0 | 1 {
  const delta = Math.abs(deltaY) >= Math.abs(deltaX) ? deltaY : deltaX;
  if (delta > 0) return 1;
  if (delta < 0) return -1;
  return 0;
}

export type SheetLayoutId = '8x1' | '4x2';

export interface SheetLayoutSpec {
  id: SheetLayoutId;
  columns: number;
  rows: number;
  label: string;
}

export const SHEET_LAYOUTS: Record<SheetLayoutId, SheetLayoutSpec> = {
  '8x1': { id: '8x1', columns: 8, rows: 1, label: '8 × 1 row' },
  '4x2': { id: '4x2', columns: 4, rows: 2, label: '4 × 2 grid' },
};

export interface SheetCell {
  index: number;
  direction: TurnaroundDirection;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Cell rectangles of an exported sheet: viewer order, left to right, then top to bottom. */
export function sheetCells(layout: SheetLayoutId, cell: { w: number; h: number }): SheetCell[] {
  const { columns } = SHEET_LAYOUTS[layout];
  return TURNAROUND_DIRECTIONS.map((direction, index) => ({
    index,
    direction,
    x: (index % columns) * cell.w,
    y: Math.floor(index / columns) * cell.h,
    w: cell.w,
    h: cell.h,
  }));
}
