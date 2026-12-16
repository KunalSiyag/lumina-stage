import { create } from 'zustand';
import type { ExportFile } from '../../shared/export/files';
import { rgbaHash } from '../../shared/image/hash';
import { cropImage, type Box, type RgbaImage } from '../../shared/image/rgba';
import type { AlphaStats } from '../../shared/pipeline/alpha';
import type { CutoutResult, Rgb } from '../../shared/pipeline/chroma';
import type { CellSize } from '../../shared/pipeline/align';
import type { CycleKind, CycleMotion, CycleResult } from '../../shared/pipeline/cycles';
import { createPipelineClient, type WorkerClient } from '../../shared/pipeline/workers';
import { loadManifest, sampleUrl } from '../samples/manifest';
import { exportClient, triggerFileDownload } from '../sprite/exportClient';
import { messageOf } from '../sprite/failure';
import { clampFps, clampFrameIndex, createPreviewClock, stepPreviewClock, type PreviewClock } from '../sprite/previewClock';

export type PhotoStatus = 'idle' | 'loading' | 'ready' | 'error';
export type PhotoSourceKind = 'sample' | 'upload';

export const SAMPLE_PHOTO_ID = 'photo-knight';
/** The documented frame counts of the locally built cycles (shared/pipeline/cycles.ts). */
export const IDLE_FRAME_COUNT = 6;
export const WALK_FRAME_COUNT = 8;
/** Every cycle loops; the preview and the exported clips both use these frame rates. */
export const DEFAULT_CYCLE_FPS: Record<CycleKind, number> = { idle: 8, walk: 12 };
export const MIN_CYCLE_FPS = 1;
export const MAX_CYCLE_FPS = 30;
/** The export writer's default sheet columns (src/shared/export/sheet.ts keeps 4). */
export const SHEET_COLUMNS = 4;

export interface PhotoSourceInfo {
  kind: PhotoSourceKind;
  name: string;
  fileName: string;
  sampleId: string | null;
  width: number;
  height: number;
}

export interface PhotoCutoutState {
  path: CutoutResult['path'];
  /** The key colour the chroma path detected from the photo border; null on the alpha path. */
  key: Rgb | null;
  keySource: 'detected' | 'alpha';
  removed: number;
  unmixedEdges: number;
  image: RgbaImage;
  stats: AlphaStats;
  cornerAlpha: { tl: number; tr: number; bl: number; br: number };
}

export interface PhotoCycleState {
  kind: CycleKind;
  frames: RgbaImage[];
  frameHashes: string[];
  /** Content pixels (alpha ≥ 16) per frame: the nonblank proof. */
  frameContent: number[];
  /** Tight content box per frame, or null for an empty frame (guarded, never expected). */
  frameBounds: (Box | null)[];
  cell: CellSize;
  baselineY: number;
  subject: Box;
  motion: CycleMotion[];
}

export interface PhotoCyclesState {
  cell: CellSize;
  pivot: { x: number; y: number };
  pivotPx: { x: number; y: number };
  idle: PhotoCycleState;
  walk: PhotoCycleState;
}

export interface PhotoExportRecord {
  kind: CycleKind;
  name: string;
  byteLength: number;
  width: number;
  height: number;
  columns: number;
  rows: number;
  frameCount: number;
  cell: CellSize;
  pivot: { x: number; y: number };
  /** Fully transparent pixels in the decoded sheet: the background survived the export. */
  transparent: number;
  /** The sheet was read back and every cell matched its preview frame byte for byte. */
  verified: boolean;
  at: number;
}

interface PhotoPreviewState {
  cycle: CycleKind;
  frameIndex: number;
  playing: boolean;
  fps: Record<CycleKind, number>;
  clock: PreviewClock;
}

interface PhotoState {
  status: PhotoStatus;
  error: string | null;
  source: PhotoSourceInfo | null;
  /** The decoded original photo, before the cutout (kept for the side-by-side preview). */
  sourceImage: RgbaImage | null;
  cutout: PhotoCutoutState | null;
  cycles: PhotoCyclesState | null;
  preview: PhotoPreviewState;
  exportBusy: CycleKind | null;
  exportError: string | null;
  lastExport: PhotoExportRecord | null;
  exports: PhotoExportRecord[];
  loadSample: () => Promise<void>;
  upload: (file: File) => Promise<void>;
  selectCycle: (kind: CycleKind) => void;
  togglePlay: () => void;
  setPlaying: (playing: boolean) => void;
  setFps: (fps: number) => void;
  scrub: (frameIndex: number) => void;
  stepFrames: (delta: number) => void;
  tick: (nowMs: number) => void;
  exportSheet: (kind: CycleKind) => Promise<ExportFile | null>;
  reset: () => void;
}

let client: WorkerClient | null = null;
let loadSeq = 0;

export function photoPipeline(): WorkerClient {
  client ??= createPipelineClient();
  return client;
}

function cornerAlpha(image: RgbaImage): PhotoCutoutState['cornerAlpha'] {
  const { width, height, data } = image;
  const at = (x: number, y: number): number => data[(y * width + x) * 4 + 3]!;
  return { tl: at(0, 0), tr: at(width - 1, 0), bl: at(0, height - 1), br: at(width - 1, height - 1) };
}

function fileStem(name: string): string {
  const stem = name.replace(/\.[^.]+$/, '').trim();
  return stem === '' ? 'photo' : stem;
}

/** Builds the per-frame stats and hashes so the automation surface never loops pixels on read. */
async function buildCycleState(kind: CycleKind, result: CycleResult): Promise<PhotoCycleState> {
  const [stats, hashes] = await Promise.all([
    Promise.all(result.frames.map((frame) => photoPipeline().call('alphaStats', { image: frame }))),
    Promise.all(result.frames.map((frame) => rgbaHash(frame))),
  ]);
  return {
    kind,
    frames: result.frames,
    frameHashes: hashes,
    frameContent: stats.map((entry) => entry.content),
    frameBounds: stats.map((entry) => entry.bounds),
    cell: result.cell,
    baselineY: result.baselineY,
    subject: result.subject,
    motion: result.motion,
  };
}

function firstByteDiff(a: ArrayLike<number>, b: ArrayLike<number>): number {
  const length = Math.min(a.length, b.length);
  for (let i = 0; i < length; i += 1) if (a[i] !== b[i]) return i;
  return a.length === b.length ? -1 : length;
}

/** The sheet grid `layoutSheet` produces for one clip at the default column count. */
function sheetGrid(frameCount: number): { columns: number; rows: number } {
  const columns = Math.min(SHEET_COLUMNS, Math.max(1, frameCount));
  return { columns, rows: Math.ceil(frameCount / columns) };
}

/**
 * Reads an exported sheet back: decodes the PNG and compares every grid cell to its cycle frame
 * byte for byte, so a verified sheet is provably the photo-derived cycle (not the original photo
 * and not a bundled sample), with its transparent background intact.
 */
async function verifySheetFile(file: ExportFile, cycle: PhotoCycleState): Promise<{ verified: boolean; transparent: number }> {
  const bytes = file.bytes.slice();
  const { image } = await photoPipeline().call('decode', { bytes }, [bytes.buffer]);
  const sheetStats = await photoPipeline().call('alphaStats', { image });
  const { columns, rows } = sheetGrid(cycle.frames.length);
  if (image.width !== columns * cycle.cell.w || image.height !== rows * cycle.cell.h) {
    return { verified: false, transparent: sheetStats.transparent };
  }
  for (let index = 0; index < cycle.frames.length; index += 1) {
    const cell = cropImage(image, {
      x: (index % columns) * cycle.cell.w,
      y: Math.floor(index / columns) * cycle.cell.h,
      w: cycle.cell.w,
      h: cycle.cell.h,
    });
    if (firstByteDiff(cell.data, cycle.frames[index]!.data) !== -1) {
      return { verified: false, transparent: sheetStats.transparent };
    }
  }
  return { verified: true, transparent: sheetStats.transparent };
}

function exportBaseName(source: PhotoSourceInfo | null): string {
  if (source?.kind === 'sample' && source.sampleId) return source.sampleId;
  return fileStem(source?.fileName ?? 'photo');
}

/** One shared local path for both sources: decode, cut out, build both cycles, measure once. */
async function adoptPhoto(
  image: RgbaImage,
  source: Omit<PhotoSourceInfo, 'width' | 'height'>,
  seq: number,
): Promise<void> {
  const pipeline = photoPipeline();
  const cutoutResult: CutoutResult = await pipeline.call('cutout', { image });
  if (seq !== loadSeq) return;
  const [stats, cyclesResult] = await Promise.all([
    pipeline.call('alphaStats', { image: cutoutResult.image }),
    pipeline.call('buildPhotoCycles', { image: cutoutResult.image }),
  ]);
  if (seq !== loadSeq) return;
  const [idle, walk] = await Promise.all([
    buildCycleState('idle', cyclesResult.idle),
    buildCycleState('walk', cyclesResult.walk),
  ]);
  if (seq !== loadSeq) return;
  usePhoto.setState({
    status: 'ready',
    error: null,
    source: { ...source, width: image.width, height: image.height },
    sourceImage: image,
    cutout: {
      path: cutoutResult.path,
      key: cutoutResult.key,
      keySource: cutoutResult.path === 'chroma' ? 'detected' : 'alpha',
      removed: cutoutResult.removed,
      unmixedEdges: cutoutResult.unmixedEdges,
      image: cutoutResult.image,
      stats,
      cornerAlpha: cornerAlpha(cutoutResult.image),
    },
    cycles: { cell: cyclesResult.cell, pivot: cyclesResult.pivot, pivotPx: cyclesResult.pivotPx, idle, walk },
    preview: {
      cycle: usePhoto.getState().preview.cycle,
      frameIndex: 0,
      playing: false,
      fps: { ...DEFAULT_CYCLE_FPS },
      clock: createPreviewClock(),
    },
    exportBusy: null,
    exportError: null,
    lastExport: null,
    exports: [],
  });
}

function loadFailed(seq: number, error: unknown, what: string): void {
  if (seq !== loadSeq) return;
  usePhoto.setState({ status: 'error', error: `${what}: ${messageOf(error)}` });
}

export const usePhoto = create<PhotoState>()((set, get) => ({
  status: 'idle',
  error: null,
  source: null,
  sourceImage: null,
  cutout: null,
  cycles: null,
  preview: { cycle: 'idle', frameIndex: 0, playing: false, fps: { ...DEFAULT_CYCLE_FPS }, clock: createPreviewClock() },
  exportBusy: null,
  exportError: null,
  lastExport: null,
  exports: [],

  async loadSample() {
    const seq = ++loadSeq;
    set({ status: 'loading', error: null });
    try {
      const manifest = await loadManifest();
      const asset = manifest.assets.find((entry) => entry.consumers.includes('photo') && entry.kind === 'photo');
      if (!asset) throw new Error('The sample manifest lists no photo asset for this tool.');
      const url = sampleUrl(asset.file);
      const response = await globalThis.fetch(url);
      if (!response.ok) throw new Error(`The sample file ${url} answered HTTP ${response.status}.`);
      const bytes = new Uint8Array(await response.arrayBuffer());
      const { image } = await photoPipeline().call('decode', { bytes }, [bytes.buffer]);
      if (image.width !== asset.width || image.height !== asset.height) {
        throw new Error(`${url} decodes to ${image.width}x${image.height}, but the manifest says ${asset.width}x${asset.height}.`);
      }
      if (seq !== loadSeq) return;
      await adoptPhoto(
        image,
        { kind: 'sample', name: asset.name.replace(/\s*\(.*\)\s*$/, ''), fileName: asset.file, sampleId: asset.id },
        seq,
      );
    } catch (error) {
      loadFailed(seq, error, 'The sample photo could not be loaded');
    }
  },

  async upload(file) {
    const seq = ++loadSeq;
    set({ status: 'loading', error: null });
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const { image } = await photoPipeline().call('decode', { bytes }, [bytes.buffer]);
      if (seq !== loadSeq) return;
      await adoptPhoto(image, { kind: 'upload', name: fileStem(file.name), fileName: file.name, sampleId: null }, seq);
    } catch (error) {
      loadFailed(seq, error, `"${file.name}" could not be decoded as a photo`);
    }
  },

  selectCycle(kind) {
    const { preview } = get();
    if (preview.cycle === kind) return;
    set({
      preview: {
        ...preview,
        cycle: kind,
        frameIndex: 0,
        playing: false,
        clock: createPreviewClock(),
      },
    });
  },

  togglePlay() {
    get().setPlaying(!get().preview.playing);
  },

  setPlaying(playing) {
    const { preview } = get();
    if (preview.playing === playing) return;
    set({ preview: { ...preview, playing, clock: createPreviewClock() } });
  },

  setFps(fps) {
    const clamped = Math.max(MIN_CYCLE_FPS, Math.min(MAX_CYCLE_FPS, clampFps(fps)));
    const { preview } = get();
    if (preview.fps[preview.cycle] === clamped) return;
    set({
      preview: {
        ...preview,
        fps: { ...preview.fps, [preview.cycle]: clamped },
        clock: createPreviewClock(),
      },
    });
  },

  scrub(frameIndex) {
    const { preview, cycles } = get();
    const count = cycles ? cycles[preview.cycle].frames.length : 0;
    if (count <= 0) return;
    // The clock restarts on a scrub so accumulated play time cannot jump the new frame forward.
    set({ preview: { ...preview, frameIndex: clampFrameIndex(frameIndex, count), clock: createPreviewClock() } });
  },

  stepFrames(delta) {
    const { preview, cycles } = get();
    const count = cycles ? cycles[preview.cycle].frames.length : 0;
    if (count <= 0) return;
    const next = (clampFrameIndex(preview.frameIndex, count) + delta + count) % count;
    set({ preview: { ...preview, frameIndex: next, playing: false, clock: createPreviewClock() } });
  },

  tick(nowMs) {
    const { preview, cycles } = get();
    const active = cycles ? cycles[preview.cycle] : null;
    if (!active || !preview.playing) return;
    const result = stepPreviewClock(preview.clock, nowMs, {
      frameIndex: preview.frameIndex,
      frameCount: active.frames.length,
      fps: preview.fps[preview.cycle],
      loop: true,
      playing: true,
    });
    set({ preview: { ...get().preview, clock: result.clock, frameIndex: result.frameIndex, playing: result.playing } });
  },

  async exportSheet(kind) {
    const { cycles, exportBusy, source, preview } = get();
    if (exportBusy !== null) return null;
    if (!cycles) {
      set({ exportError: 'Cut out a photo first; there is no cycle to export yet.' });
      return null;
    }
    const cycle = cycles[kind];
    set({ exportBusy: kind, exportError: null });
    try {
      const file = await exportClient().call('exportFile', {
        kind: 'sheet',
        clips: [{ name: kind, fps: preview.fps[kind], loop: true, frames: cycle.frames }],
        baseName: `${exportBaseName(source)}-${kind}`,
        columns: SHEET_COLUMNS,
      });
      triggerFileDownload(file);
      const verification = await verifySheetFile(file, cycle);
      const { columns, rows } = sheetGrid(cycle.frames.length);
      const record: PhotoExportRecord = {
        kind,
        name: file.name,
        byteLength: file.bytes.byteLength,
        width: columns * cycle.cell.w,
        height: rows * cycle.cell.h,
        columns,
        rows,
        frameCount: cycle.frames.length,
        cell: cycle.cell,
        pivot: cycles.pivot,
        transparent: verification.transparent,
        verified: verification.verified,
        at: Date.now(),
      };
      set((state) => ({ exportBusy: null, lastExport: record, exports: [...state.exports, record] }));
      return file;
    } catch (error) {
      set({ exportBusy: null, exportError: `The ${kind} sheet could not be written: ${messageOf(error)}` });
      return null;
    }
  },

  reset() {
    loadSeq += 1;
    set({
      status: 'idle',
      error: null,
      source: null,
      sourceImage: null,
      cutout: null,
      cycles: null,
      preview: { cycle: 'idle', frameIndex: 0, playing: false, fps: { ...DEFAULT_CYCLE_FPS }, clock: createPreviewClock() },
      exportBusy: null,
      exportError: null,
      lastExport: null,
      exports: [],
    });
  },
}));

/** Test helper: fresh store and a terminated worker so no reply leaks between tests. */
export function resetPhoto(): void {
  usePhoto.getState().reset();
  client?.terminate();
  client = null;
}
