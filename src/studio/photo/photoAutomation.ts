import { DEFAULT_CHROMA_OPTIONS } from '../../shared/pipeline/chroma';
import type { CycleKind } from '../../shared/pipeline/cycles';
import { DEFAULT_CYCLE_FPS, SHEET_COLUMNS, usePhoto, type PhotoCycleState } from './photoStore';

function keyToHex(rgb: readonly [number, number, number] | readonly number[]): string {
  return `#${rgb.map((channel) => Math.round(channel).toString(16).padStart(2, '0')).join('')}`;
}

/** Collapses IEEE -0 to 0 so a snapshot survives its JSON round trip through the registry. */
function normal(value: number): number {
  return value === 0 ? 0 : value;
}

function cycleSnapshot(cycle: PhotoCycleState) {
  return {
    kind: cycle.kind,
    frameCount: cycle.frames.length,
    cell: { ...cycle.cell },
    baselineY: cycle.baselineY,
    subject: { ...cycle.subject },
    frames: cycle.frames.map((frame, index) => ({
      index,
      width: frame.width,
      height: frame.height,
      content: cycle.frameContent[index] ?? 0,
      bounds: cycle.frameBounds[index],
      hash: cycle.frameHashes[index] ?? '',
    })),
    motion: cycle.motion.map((motion) => ({
      index: motion.index,
      bobY: normal(motion.bobY),
      scaleX: normal(motion.scaleX),
      scaleY: normal(motion.scaleY),
      leanX: normal(motion.leanX),
    })),
  };
}

/**
 * `window.__studio.photo` (architecture.md §13): the loaded photo, the detected background key
 * colour (never the API key), the cutout's alpha census, both locally built cycles with per-frame
 * content and hashes, the live preview state, and the export history. Read-only, JSON-serializable,
 * no pixels, no key material.
 */
export function photoSnapshot() {
  const state = usePhoto.getState();
  const cycles = state.cycles;
  const active: PhotoCycleState | null = cycles ? cycles[state.preview.cycle] : null;
  const previewFps = active ? state.preview.fps[active.kind] : DEFAULT_CYCLE_FPS[state.preview.cycle];
  const previewFrameCount = active?.frames.length ?? 0;
  const previewCycle: CycleKind = state.preview.cycle;

  return {
    status: state.status,
    error: state.error,
    source: state.source
      ? {
          kind: state.source.kind,
          name: state.source.name,
          fileName: state.source.fileName,
          sampleId: state.source.sampleId,
          width: state.source.width,
          height: state.source.height,
        }
      : null,
    key: state.cutout
      ? {
          rgb: state.cutout.key ? [...state.cutout.key] : null,
          hex: state.cutout.key ? keyToHex(state.cutout.key) : null,
          css: state.cutout.key ? `rgb(${state.cutout.key.join(', ')})` : null,
          source: state.cutout.keySource,
          tolerance: DEFAULT_CHROMA_OPTIONS.tolerance,
        }
      : null,
    cutout: state.cutout
      ? {
          present: true,
          path: state.cutout.path,
          width: state.cutout.image.width,
          height: state.cutout.image.height,
          removed: state.cutout.removed,
          unmixedEdges: state.cutout.unmixedEdges,
          cornerAlpha: { ...state.cutout.cornerAlpha },
          stats: {
            total: state.cutout.stats.total,
            transparent: state.cutout.stats.transparent,
            partial: state.cutout.stats.partial,
            opaque: state.cutout.stats.opaque,
            content: state.cutout.stats.content,
          },
          subjectBox: state.cutout.stats.bounds,
        }
      : null,
    cycles: cycles
      ? {
          present: true,
          cell: { ...cycles.cell },
          pivot: { ...cycles.pivot },
          pivotPx: { ...cycles.pivotPx },
          idle: cycleSnapshot(cycles.idle),
          walk: cycleSnapshot(cycles.walk),
        }
      : null,
    preview: {
      cycle: previewCycle,
      frameCount: previewFrameCount,
      frameIndex: clampPreviewIndex(state.preview.frameIndex, previewFrameCount),
      fps: previewFps,
      fpsPerCycle: { ...state.preview.fps },
      playing: state.preview.playing,
      loop: true,
      cell: cycles ? { ...cycles.cell } : null,
      pivot: cycles ? { ...cycles.pivot } : null,
    },
    export: {
      busy: state.exportBusy,
      error: state.exportError,
      last: state.lastExport,
      count: state.exports.length,
      sheetColumns: SHEET_COLUMNS,
    },
  };
}

function clampPreviewIndex(index: number, frameCount: number): number {
  return frameCount <= 0 ? 0 : Math.max(0, Math.min(frameCount - 1, Math.trunc(index)));
}
