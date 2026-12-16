import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../../src/shared/pipeline/workers', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../../../src/shared/pipeline/workers')>();
  const { inProcessPipelineClient: client } = await import('../../../fixtures/pipeline-worker');
  return { ...original, createPipelineClient: () => client() };
});

import { cellAt, cellsAlong, PAINTER_COLS, PAINTER_ROWS, type PainterPoint } from '../../../../src/studio/tiles/painter';
import { resetTiles, useTiles } from '../../../../src/studio/tiles/tilesStore';

const T = 32;
const center = (x: number, y: number): PainterPoint => ({ x: x * T + T / 2, y: y * T + T / 2 });

describe('cellAt', () => {
  it('maps a cell centre, an inner edge and a corner to their cells', () => {
    expect(cellAt(center(3, 2), PAINTER_COLS, PAINTER_ROWS, T)).toEqual({ x: 3, y: 2 });
    expect(cellAt({ x: 64, y: 63.9 }, PAINTER_COLS, PAINTER_ROWS, T)).toEqual({ x: 2, y: 1 });
    expect(cellAt({ x: 0, y: 0 }, PAINTER_COLS, PAINTER_ROWS, T)).toEqual({ x: 0, y: 0 });
  });

  it('returns null for every point outside the grid', () => {
    for (const point of [
      { x: -1, y: 10 },
      { x: 10, y: -0.5 },
      { x: PAINTER_COLS * T, y: 10 },
      { x: 10, y: PAINTER_ROWS * T },
      { x: 9999, y: 9999 },
    ]) {
      expect(cellAt(point, PAINTER_COLS, PAINTER_ROWS, T)).toBeNull();
    }
  });
});

describe('cellsAlong', () => {
  it('walks every cell of a horizontal row drag, in traversal order', () => {
    const cells = cellsAlong(center(2, 5), center(6, 5), PAINTER_COLS, PAINTER_ROWS, T);
    expect(cells).toEqual([
      { x: 2, y: 5 },
      { x: 3, y: 5 },
      { x: 4, y: 5 },
      { x: 5, y: 5 },
      { x: 6, y: 5 },
    ]);
  });

  it('interpolates cells a fast drag jumps over, so no traversed cell is skipped', () => {
    expect(cellsAlong(center(2, 5), center(5, 5), PAINTER_COLS, PAINTER_ROWS, T)).toEqual([
      { x: 2, y: 5 },
      { x: 3, y: 5 },
      { x: 4, y: 5 },
      { x: 5, y: 5 },
    ]);
  });

  it('follows a diagonal through the four touched cells without duplicates', () => {
    expect(cellsAlong(center(0, 0), center(3, 3), PAINTER_COLS, PAINTER_ROWS, T)).toEqual([
      { x: 0, y: 0 },
      { x: 1, y: 1 },
      { x: 2, y: 2 },
      { x: 3, y: 3 },
    ]);
  });

  it('returns just the one cell of a still pointer, and drops samples that leave the grid', () => {
    expect(cellsAlong(center(4, 4), center(4, 4), PAINTER_COLS, PAINTER_ROWS, T)).toEqual([{ x: 4, y: 4 }]);
    const toOutside = { x: (PAINTER_COLS + 4) * T, y: 2 * T + T / 2 };
    expect(cellsAlong(center(17, 2), toOutside, PAINTER_COLS, PAINTER_ROWS, T)).toEqual([
      { x: 17, y: 2 },
      { x: 18, y: 2 },
      { x: 19, y: 2 },
    ]);
  });
});

describe('painter actions on the store', () => {
  beforeEach(() => {
    resetTiles();
    useTiles.setState({ painter: { ...useTiles.getState().painter, selectedTile: 15, tileSize: T } });
  });

  it('paints the traversed cells of one drag and no others, then stops on release', () => {
    const store = useTiles.getState();
    store.beginPaint(center(2, 5));
    store.paintTo(center(3, 5));
    store.paintTo(center(4, 5));
    store.paintTo(center(5, 5));

    expect(useTiles.getState().painter.cells).toEqual([
      { x: 2, y: 5, tile: 15 },
      { x: 3, y: 5, tile: 15 },
      { x: 4, y: 5, tile: 15 },
      { x: 5, y: 5, tile: 15 },
    ]);

    // A move that leaves the grid on its way to the release point paints nothing on the way out.
    useTiles.getState().paintTo({ x: (PAINTER_COLS + 6) * T, y: 5 * T + T / 2 });
    expect(useTiles.getState().painter.cells).toHaveLength(4);

    // Releasing stops painting, and later moves must not paint.
    useTiles.getState().endPaint();
    expect(useTiles.getState().painter.painting).toBe(false);
    useTiles.getState().paintTo(center(9, 9));
    expect(useTiles.getState().painter.cells).toHaveLength(4);
  });

  it('interpolates cells one in-grid move jumps over', () => {
    useTiles.getState().beginPaint(center(2, 5));
    useTiles.getState().paintTo(center(6, 5));
    useTiles.getState().endPaint();
    expect(useTiles.getState().painter.cells).toEqual([
      { x: 2, y: 5, tile: 15 },
      { x: 3, y: 5, tile: 15 },
      { x: 4, y: 5, tile: 15 },
      { x: 5, y: 5, tile: 15 },
      { x: 6, y: 5, tile: 15 },
    ]);
  });

  it('paints exactly one cell for a single click, and the release alone never paints', () => {
    useTiles.getState().beginPaint(center(7, 3));
    useTiles.getState().endPaint();
    expect(useTiles.getState().painter.cells).toEqual([{ x: 7, y: 3, tile: 15 }]);

    useTiles.getState().beginPaint(center(10, 8));
    useTiles.getState().endPaint();
    expect(useTiles.getState().painter.cells).toEqual([
      { x: 7, y: 3, tile: 15 },
      { x: 10, y: 8, tile: 15 },
    ]);
  });

  it('ignores paints with no stamp selected and repainting keeps the grid stable', () => {
    useTiles.setState({ painter: { ...useTiles.getState().painter, selectedTile: null } });
    useTiles.getState().beginPaint(center(1, 1));
    expect(useTiles.getState().painter.cells).toEqual([]);

    useTiles.setState({ painter: { ...useTiles.getState().painter, selectedTile: 4 } });
    useTiles.getState().beginPaint(center(1, 1));
    useTiles.getState().endPaint();
    useTiles.getState().beginPaint(center(1, 1));
    useTiles.getState().endPaint();
    expect(useTiles.getState().painter.cells).toEqual([{ x: 1, y: 1, tile: 4 }]);
    expect(useTiles.getState().painter.log).toHaveLength(1);
  });

  it('clears the grid but keeps the stamp', () => {
    useTiles.getState().beginPaint(center(0, 0));
    useTiles.getState().endPaint();
    useTiles.getState().clearPainter();
    const painter = useTiles.getState().painter;
    expect(painter.cells).toEqual([]);
    expect(painter.selectedTile).toBe(15);
  });
});
