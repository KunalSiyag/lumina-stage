import { create } from 'zustand';
import type { DitherMode, GridDetection, PixelizeOptions, PixelizeResult } from '../../shared/pipeline/pixelize';
import { FIXED_PALETTES } from '../../shared/pipeline/pixelize';
import type { ExportFile } from '../../shared/export/files';
import { safeFileStem } from '../../shared/export/files';
import { layoutSheet } from '../../shared/export/sheet';
import type { ExportClip } from '../../shared/export/types';
import type { RgbaImage } from '../../shared/image/rgba';
import { exportClient, triggerFileDownload } from './exportClient';
import { messageOf } from './failure';
import { MAX_ANCHOR_BYTES, decodeBytes, pipelineClient } from './pipeline';
import { useSprite } from './spriteStore';

/** Ordered-dither amplitude, per library/pipeline.md §6 (documented default). */
export const PIXEL_DITHER_STRENGTH = 32;
/** Palette colour limits offered for the automatic OKLab k-means palette. */
export const PIXEL_PALETTE_SIZES = [2, 4, 8, 16] as const;
/** Manual grid steps offered in the override control (detection searches 2..16). */
export const PIXEL_MANUAL_GRIDS = [2, 3, 4, 5, 6, 8, 10, 12, 16] as const;
/** Nearest-neighbour preview zoom factors. */
export const PIXEL_ZOOMS = [1, 2, 4, 8] as const;
/** Columns of the native PNG sheet. */
export const PIXEL_SHEET_COLUMNS = 4;

export type PixelPaletteMode = keyof typeof FIXED_PALETTES | 'auto';
export type PixelBusy = 'load' | 'build' | null;

export interface PixelSourceView {
  kind: 'project' | 'upload';
  label: string;
  fileName: string | null;
  frameCount: number;
  width: number;
  height: number;
}

/** How the source frames group into named clips for the sheet writer. */
interface PixelSourceClip {
  name: string;
  fps: number;
  loop: boolean;
  frameCount: number;
}

export interface PixelExportRecord {
  name: string;
  mime: string;
  byteLength: number;
  width: number;
  height: number;
  columns: number;
  rows: number;
  cellW: number;
  cellH: number;
  frameCount: number;
  baseName: string;
  at: number;
}

interface PixelFlowState {
  source: PixelSourceView | null;
  frames: RgbaImage[] | null;
  sourceClips: PixelSourceClip[] | null;
  detection: GridDetection | null;
  manualGrid: number | null;
  paletteMode: PixelPaletteMode;
  paletteSize: number;
  dither: DitherMode;
  result: PixelizeResult | null;
  previewFrameIndex: number;
  previewZoom: number;
  busy: PixelBusy;
  error: string | null;
  exportBusy: boolean;
  exportError: string | null;
  exportRecord: PixelExportRecord | null;
  downloadCount: number;
  loadProjectFrames: () => Promise<void>;
  uploadFile: (file: File) => Promise<void>;
  setManualGrid: (grid: number | null) => void;
  setPaletteMode: (mode: PixelPaletteMode) => void;
  setPaletteSize: (size: number) => void;
  setDither: (mode: DitherMode) => void;
  setPreviewFrameIndex: (index: number) => void;
  stepPreviewFrame: (delta: number) => void;
  setPreviewZoom: (zoom: number) => void;
  rebuild: () => Promise<void>;
  exportSheet: () => Promise<ExportFile | null>;
  reset: () => void;
}

/** Guards against superseded work when a new source is adopted mid-load. */
let loadSeq = 0;
/** Guards against superseded rebuilds when several controls change quickly. */
let buildSeq = 0;

const initialFlow = () =>
  ({
    source: null,
    frames: null,
    sourceClips: null,
    detection: null,
    manualGrid: null,
    paletteMode: 'auto',
    paletteSize: 8,
    dither: 'off',
    result: null,
    previewFrameIndex: 0,
    previewZoom: 4,
    busy: null,
    error: null,
    exportBusy: false,
    exportError: null,
    exportRecord: null,
    downloadCount: 0,
  }) satisfies Omit<PixelFlowState, keyof PixelFlowActions>;

type PixelFlowActions = Pick<
  PixelFlowState,
  | 'loadProjectFrames'
  | 'uploadFile'
  | 'setManualGrid'
  | 'setPaletteMode'
  | 'setPaletteSize'
  | 'setDither'
  | 'setPreviewFrameIndex'
  | 'stepPreviewFrame'
  | 'setPreviewZoom'
  | 'rebuild'
  | 'exportSheet'
  | 'reset'
>;

export const usePixelFlow = create<PixelFlowState>((set, get) => ({
  ...initialFlow(),

  async loadProjectFrames() {
    const sprite = useSprite.getState();
    const clips = sprite.clips;
    const frames = clips.flatMap((clip) => clip.frames);
    if (clips.length === 0 || frames.length === 0) {
      set({
        error:
          'There are no aligned clips in this project yet, so there is nothing to convert. Load the sample character or align clips first — everything here runs locally.',
      });
      return;
    }
    const { width, height } = frames[0]!;
    if (!frames.every((frame) => frame.width === width && frame.height === height)) {
      set({
        error: 'The pixel pass needs one shared frame size across every clip; re-align the project clips first. Nothing was converted.',
      });
      return;
    }
    const sourceClips = clips.map((clip) => ({
      name: clip.name,
      fps: clip.fps,
      loop: clip.loop,
      frameCount: clip.frames.length,
    }));
    await adoptSource(
      set,
      get,
      { kind: 'project', label: sprite.name, fileName: null, frameCount: frames.length, width, height },
      frames,
      sourceClips,
    );
  },

  async uploadFile(file) {
    if (file.size > MAX_ANCHOR_BYTES) {
      set({ error: `${file.name} is larger than 25 MB; nothing was read.` });
      return;
    }
    const seq = ++loadSeq;
    set({ busy: 'load', error: null });
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const { image } = await decodeBytes(bytes, 'the pixel pass');
      if (seq !== loadSeq) return;
      const label = safeFileStem(file.name.replace(/\.[^.]+$/, ''));
      await adoptSource(
        set,
        get,
        { kind: 'upload', label, fileName: file.name, frameCount: 1, width: image.width, height: image.height },
        [image],
        [{ name: label, fps: 12, loop: true, frameCount: 1 }],
      );
    } catch (error) {
      if (seq !== loadSeq) return;
      set({ busy: null, error: error instanceof RangeError ? error.message : `${file.name} could not be read as an image: ${messageOf(error)}` });
    }
  },

  setManualGrid(grid) {
    set({ manualGrid: grid });
    void get().rebuild();
  },

  setPaletteMode(mode) {
    set({ paletteMode: mode });
    void get().rebuild();
  },

  setPaletteSize(size) {
    set({ paletteSize: size });
    void get().rebuild();
  },

  setDither(mode) {
    set({ dither: mode });
    void get().rebuild();
  },

  setPreviewFrameIndex(index) {
    const frameCount = get().result?.frames.length ?? 0;
    set({ previewFrameIndex: clampIndex(index, frameCount) });
  },

  stepPreviewFrame(delta) {
    const { previewFrameIndex, result } = get();
    const frameCount = result?.frames.length ?? 0;
    set({ previewFrameIndex: clampIndex(previewFrameIndex + delta, frameCount) });
  },

  setPreviewZoom(zoom) {
    set({ previewZoom: zoom });
  },

  async rebuild() {
    const state = get();
    if (!state.frames || state.frames.length === 0) return;
    const seq = ++buildSeq;
    set({ busy: 'build' });
    const options: PixelizeOptions = {
      palette: state.paletteMode,
      paletteSize: state.paletteSize,
      dither: state.dither,
      ditherStrength: PIXEL_DITHER_STRENGTH,
    };
    if (state.manualGrid !== null) options.grid = state.manualGrid;
    try {
      const result = await pipelineClient().call('pixelize', { frames: state.frames, options });
      if (seq !== buildSeq) return;
      set((current) => ({
        busy: null,
        error: null,
        result,
        previewFrameIndex: clampIndex(current.previewFrameIndex, result.frames.length),
      }));
    } catch (error) {
      if (seq !== buildSeq) return;
      set({ busy: null, result: null, error: `The pixel pass failed: ${messageOf(error)}` });
    }
  },

  async exportSheet() {
    const state = get();
    if (state.exportBusy) return null;
    const { result, source, sourceClips } = state;
    if (!result || !source || !sourceClips || result.frames.length === 0) {
      set({ exportError: 'There is nothing to export yet: load the sample, project frames or an image first.' });
      return null;
    }
    let offset = 0;
    const clips: ExportClip[] = sourceClips.map((clip) => {
      const frames = result.frames.slice(offset, offset + clip.frameCount);
      offset += clip.frameCount;
      return { name: clip.name, fps: clip.fps, loop: clip.loop, frames };
    });
    const baseName = `${source.label}-pixel`;
    set({ exportBusy: true, exportError: null });
    try {
      const file = await exportClient().call('exportFile', { kind: 'sheet', clips, baseName, columns: PIXEL_SHEET_COLUMNS });
      triggerFileDownload(file);
      const layout = layoutSheet(clips, { columns: PIXEL_SHEET_COLUMNS });
      const record: PixelExportRecord = {
        name: file.name,
        mime: file.mime,
        byteLength: file.bytes.byteLength,
        width: layout.width,
        height: layout.height,
        columns: layout.columns,
        rows: layout.rows,
        cellW: layout.cellW,
        cellH: layout.cellH,
        frameCount: layout.frames.length,
        baseName,
        at: Date.now(),
      };
      set((current) => ({ exportBusy: false, exportRecord: record, downloadCount: current.downloadCount + 1 }));
      return file;
    } catch (error) {
      set({ exportBusy: false, exportError: `The pixel sheet could not be written: ${messageOf(error)}` });
      return null;
    }
  },

  reset() {
    loadSeq += 1;
    buildSeq += 1;
    set(initialFlow());
  },
}));

function clampIndex(index: number, frameCount: number): number {
  if (!Number.isFinite(index) || frameCount <= 0) return 0;
  return Math.min(Math.max(0, Math.trunc(index)), frameCount - 1);
}

type SetState = (partial: Partial<PixelFlowState>) => void;
type GetState = () => PixelFlowState;

/**
 * One character-level detection pass over every frame (never per frame), then the first build.
 * The manual override starts cleared for a new character: its grid belongs to the previous one.
 */
async function adoptSource(
  set: SetState,
  get: GetState,
  source: PixelSourceView,
  frames: RgbaImage[],
  sourceClips: PixelSourceClip[],
): Promise<void> {
  const seq = ++loadSeq;
  set({ busy: 'load', error: null, exportError: null });
  try {
    const detection = await pipelineClient().call('detectGrid', { frames });
    if (seq !== loadSeq) return;
    set({
      source,
      frames,
      sourceClips,
      detection,
      manualGrid: null,
      result: null,
      exportRecord: null,
      previewFrameIndex: 0,
    });
    await get().rebuild();
  } catch (error) {
    if (seq !== loadSeq) return;
    set({ busy: null, result: null, error: `The pixel pass could not start: ${messageOf(error)}` });
  }
}

/** Test helper: fresh store (the wizard resets it through projectActions on every project transition). */
export function resetPixelFlow(): void {
  usePixelFlow.getState().reset();
}
