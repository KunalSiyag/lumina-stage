import type { TileExportRecord, TileSizeId } from './tilesStore';
import { TILE_SIZES, useTiles } from './tilesStore';
import type { TileGeneration } from './materialGenerate';

/** Generation fields of `window.__studio.tiles`: everything except the returned bytes. */
function generationSnapshot(generation: TileGeneration) {
  return {
    status: generation.status,
    attempts: generation.attempts,
    request: generation.request,
    failure: generation.failure,
    result: generation.result,
    returned: generation.returned
      ? { width: generation.returned.width, height: generation.returned.height, mimeType: generation.returned.mimeType, byteLength: generation.returned.bytes.byteLength }
      : null,
    startedAt: generation.startedAt,
    finishedAt: generation.finishedAt,
  };
}

function exportSnapshot(record: TileExportRecord) {
  return { ...record };
}

/**
 * `window.__studio.tiles` (architecture.md §13 plus the fields the tile assertions read):
 * the material, the seam report, the active layout and tile size, the composed set with every
 * mask, the painter grid, the downloads and the generation. Read-only, no pixels, no key.
 */
export function tilesSnapshot() {
  const state = useTiles.getState();
  const { material, seam, composition, painter } = state;
  return {
    status: state.status,
    error: state.error,
    material: material
      ? { source: material.source, id: material.id, name: material.name, width: material.image.width, height: material.image.height, hash: material.hash, prompt: material.prompt }
      : null,
    seam,
    layout: state.layout,
    tileSize: state.tileSize,
    tileSizes: [...TILE_SIZES] as TileSizeId[],
    tileCount: composition ? composition.tileCount : null,
    compose: { status: state.composeStatus, error: state.composeError },
    composed: composition
      ? {
          status: 'ready' as const,
          layout: composition.layout,
          tileSize: composition.tileSize,
          tileCount: composition.tileCount,
          columns: composition.manifest.columns,
          rows: composition.manifest.rows,
          sheetWidth: composition.sheet.width,
          sheetHeight: composition.sheet.height,
          sheetHash: composition.sheetHash,
          image: composition.manifest.image,
          terrain: composition.manifest.terrain,
          tiles: composition.manifest.tiles.map((tile) => ({ index: tile.index, atlas: { ...tile.atlas }, mask: tile.mask })),
        }
      : null,
    painter: {
      cols: painter.cols,
      rows: painter.rows,
      tileSize: painter.tileSize,
      cells: painter.cells.map((cell) => ({ ...cell })),
      painted: painter.cells.length,
      selectedTile: painter.selectedTile,
      painting: painter.painting,
      log: painter.log.map((entry) => ({ ...entry })),
    },
    export: {
      busy: state.exportBusy,
      error: state.exportError,
      count: state.exports.length,
      records: state.exports.map(exportSnapshot),
      last: state.lastExport ? exportSnapshot(state.lastExport) : null,
    },
    prompt: state.prompt,
    generation: generationSnapshot(state.generation),
  };
}
