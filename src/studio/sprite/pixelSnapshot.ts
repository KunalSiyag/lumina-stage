import { FIXED_PALETTES } from '../../shared/pipeline/pixelize';
import { PIXEL_DITHER_STRENGTH, usePixelFlow } from './pixelFlow';

/**
 * `window.__studio.pixel` (architecture.md §13): the pixel-art pass — grid (with its confidence),
 * the one shared palette, the dither setting, the native output, and the native sheet export.
 * Read-only; never pixels, never the key.
 */
export function pixelSnapshot() {
  const state = usePixelFlow.getState();
  const result = state.result;
  const detection = state.detection;
  const grid = result?.grid ?? (detection ? { x: detection.x, y: detection.y } : null);
  const first = result?.frames[0] ?? null;
  const status: 'idle' | 'busy' | 'ready' | 'error' =
    state.error !== null && result === null ? 'error' : result !== null ? 'ready' : state.busy !== null ? 'busy' : 'idle';

  return {
    status,
    busy: state.busy,
    source: state.source ? { ...state.source } : null,
    grid: {
      x: grid?.x ?? 1,
      y: grid?.y ?? 1,
      source: result ? result.gridSource : detection ? 'detected' : 'none',
      manual: state.manualGrid,
      detection: detection ? { ...detection } : null,
      lowConfidence: detection !== null && !detection.reliable,
    },
    palette: {
      mode: state.paletteMode,
      size: state.paletteMode === 'auto' ? state.paletteSize : (FIXED_PALETTES[state.paletteMode]?.colors.length ?? null),
      source: result?.paletteSource ?? null,
      name: result?.paletteName ?? null,
      colors: result ? result.palette.map((colour) => [colour[0]!, colour[1]!, colour[2]!]) : null,
    },
    dither: { mode: state.dither, strength: PIXEL_DITHER_STRENGTH },
    output: first
      ? {
          frameCount: result!.frames.length,
          width: first.width,
          height: first.height,
          previewFrameIndex: state.previewFrameIndex,
          previewZoom: state.previewZoom,
        }
      : null,
    export: {
      busy: state.exportBusy,
      error: state.exportError,
      lastExport: state.exportRecord ? { ...state.exportRecord } : null,
      downloadCount: state.downloadCount,
    },
  };
}
