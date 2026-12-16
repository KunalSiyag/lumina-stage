import { useEffect, useMemo, useRef, type PointerEvent as ReactPointerEvent } from 'react';
import type { RgbaImage } from '../../shared/image/rgba';
import type { TilesetManifest } from '../../shared/export/tileset-manifest';
import type { PainterPoint } from './painter';
import { useTiles } from './tilesStore';

/** Empty cells render as a dark two-tone checker with a hairline grid; painted cells are exact tile pixels. */
const EMPTY_CELL_A = '#0b0e13';
const EMPTY_CELL_B = '#11151d';
const EMPTY_GRID_LINE = 'rgba(255, 255, 255, 0.06)';

interface TilePainterProps {
  sheet: RgbaImage;
  manifest: TilesetManifest;
  testId: string;
}

/**
 * The stamp painter: pointer down starts painting, every traversed cell is stamped (interpolated
 * in the store so a fast drag cannot skip a cell), release stops. Painted cells are copied
 * pixel-exact from the composed sheet, so the canvas can be compared against the tiles themselves.
 */
export function TilePainter({ sheet, manifest, testId }: TilePainterProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const cols = useTiles((state) => state.painter.cols);
  const rows = useTiles((state) => state.painter.rows);
  const cells = useTiles((state) => state.painter.cells);
  const tileSize = manifest.tileSize;

  const sheetCanvas = useMemo(() => {
    const canvas = document.createElement('canvas');
    canvas.width = sheet.width;
    canvas.height = sheet.height;
    const context = canvas.getContext('2d');
    if (context) context.putImageData(new ImageData(sheet.data as Uint8ClampedArray<ArrayBuffer>, sheet.width, sheet.height), 0, 0);
    return canvas;
  }, [sheet]);

  const painted = useMemo(() => new Map(cells.map((cell) => [`${cell.x},${cell.y}`, cell.tile])), [cells]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext('2d');
    if (!canvas || !context) return;
    for (let y = 0; y < rows; y += 1) {
      for (let x = 0; x < cols; x += 1) {
        const tile = painted.get(`${x},${y}`);
        if (tile === undefined) {
          context.fillStyle = (x + y) % 2 === 0 ? EMPTY_CELL_A : EMPTY_CELL_B;
          context.fillRect(x * tileSize, y * tileSize, tileSize, tileSize);
          context.strokeStyle = EMPTY_GRID_LINE;
          context.lineWidth = 1;
          context.strokeRect(x * tileSize + 0.5, y * tileSize + 0.5, tileSize - 1, tileSize - 1);
        } else {
          const atlas = manifest.tiles[tile]?.atlas;
          if (!atlas) continue;
          context.drawImage(sheetCanvas, atlas.x * tileSize, atlas.y * tileSize, tileSize, tileSize, x * tileSize, y * tileSize, tileSize, tileSize);
        }
      }
    }
  }, [cols, rows, painted, sheetCanvas, manifest, tileSize]);

  const toCanvasPoint = (event: ReactPointerEvent<HTMLCanvasElement>): PainterPoint => {
    const canvas = event.currentTarget;
    const rect = canvas.getBoundingClientRect();
    const scaleX = rect.width === 0 ? 1 : canvas.width / rect.width;
    const scaleY = rect.height === 0 ? 1 : canvas.height / rect.height;
    return { x: (event.clientX - rect.left) * scaleX, y: (event.clientY - rect.top) * scaleY };
  };

  return (
    <div className="st-tiles-painter-view">
      <canvas
        ref={canvasRef}
        width={cols * tileSize}
        height={rows * tileSize}
        data-testid={testId}
        aria-label={`Terrain painter: ${cols} by ${rows} cells. Drag to paint with the selected stamp.`}
        role="img"
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId);
          useTiles.getState().beginPaint(toCanvasPoint(event));
        }}
        onPointerMove={(event) => {
          if (!useTiles.getState().painter.painting) return;
          useTiles.getState().paintTo(toCanvasPoint(event));
        }}
        onPointerUp={() => {
          useTiles.getState().endPaint();
        }}
        onPointerCancel={() => {
          useTiles.getState().endPaint();
        }}
      />
    </div>
  );
}
