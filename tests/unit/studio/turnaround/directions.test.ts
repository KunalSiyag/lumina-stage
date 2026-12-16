import { describe, expect, it } from 'vitest';
import {
  TURNAROUND_DIRECTIONS,
  orderByDirection,
  sheetCells,
  stepIndex,
  wheelStep,
} from '../../../../src/studio/turnaround/directions';

const SHEET_ORDER = ['S', 'SE', 'E', 'NE', 'N', 'NW', 'W', 'SW'];

describe('turnaround directions', () => {
  it('uses the viewer order N, NE, E, SE, S, SW, W, NW', () => {
    expect([...TURNAROUND_DIRECTIONS]).toEqual(['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW']);
  });

  it('reorders the sample sheet by label, not by position', () => {
    const ordered = orderByDirection(SHEET_ORDER.map((label) => `view-${label}`), SHEET_ORDER);
    expect(ordered.map((entry) => entry.direction)).toEqual([...TURNAROUND_DIRECTIONS]);
    expect(ordered.map((entry) => entry.item)).toEqual(TURNAROUND_DIRECTIONS.map((label) => `view-${label}`));
    expect(ordered.map((entry) => entry.sheetIndex)).toEqual([4, 3, 2, 1, 0, 7, 6, 5]);
  });

  it('rejects label sets that are not exactly the eight directions', () => {
    const items = Array.from({ length: 8 }, (_, index) => index);
    expect(() => orderByDirection(items.slice(1), SHEET_ORDER.slice(1))).toThrow(/exactly 8 views/);
    expect(() => orderByDirection(items, ['S', 'SE', 'E', 'NE', 'N', 'NW', 'W', 'UP'])).toThrow(/Unknown.*UP/);
    expect(() => orderByDirection(items, ['S', 'S', 'E', 'NE', 'N', 'NW', 'W', 'SW'])).toThrow(/twice: S/);
  });

  it('steps one position and wraps at both ends', () => {
    expect(stepIndex(0, 1)).toBe(1);
    expect(stepIndex(7, 1)).toBe(0);
    expect(stepIndex(0, -1)).toBe(7);
    expect(stepIndex(3, -1)).toBe(2);
    let index = 0;
    const seen: string[] = [];
    for (let i = 0; i < 8; i += 1) {
      index = stepIndex(index, 1);
      seen.push(TURNAROUND_DIRECTIONS[index]!);
    }
    expect(seen).toEqual(['NE', 'E', 'SE', 'S', 'SW', 'W', 'NW', 'N']);
  });

  it('turns any wheel event into at most one step in its dominant direction', () => {
    expect(wheelStep(100)).toBe(1);
    expect(wheelStep(1200)).toBe(1);
    expect(wheelStep(-3)).toBe(-1);
    expect(wheelStep(0, 40)).toBe(1);
    expect(wheelStep(0, -40)).toBe(-1);
    expect(wheelStep(5, -40)).toBe(-1);
    expect(wheelStep(0, 0)).toBe(0);
  });

  it('lays out 8x1 and 4x2 sheets row-major in viewer order', () => {
    const cell = { w: 288, h: 544 };
    expect(sheetCells('8x1', cell).map(({ direction, x, y }) => [direction, x, y])).toEqual(
      TURNAROUND_DIRECTIONS.map((direction, index) => [direction, index * 288, 0]),
    );
    expect(sheetCells('4x2', cell).map(({ direction, x, y }) => [direction, x, y])).toEqual([
      ['N', 0, 0], ['NE', 288, 0], ['E', 576, 0], ['SE', 864, 0],
      ['S', 0, 544], ['SW', 288, 544], ['W', 576, 544], ['NW', 864, 544],
    ]);
  });
});
