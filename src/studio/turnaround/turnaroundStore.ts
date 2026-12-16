import { create } from 'zustand';
import { safeFileStem, type ExportFile } from '../../shared/export/files';
import type { ExportClip } from '../../shared/export/types';
import { rgbaHash } from '../../shared/image/hash';
import { createPipelineClient, type WorkerClient } from '../../shared/pipeline/workers';
import { exportClient, triggerFileDownload } from '../sprite/exportClient';
import { messageOf } from '../sprite/failure';
import {
  SHEET_LAYOUTS,
  TURNAROUND_DIRECTIONS,
  sheetCells,
  stepIndex,
  type SheetCell,
  type SheetLayoutId,
  type TurnaroundDirection,
} from './directions';
import { buildSampleTurnaround, type TurnaroundSet } from './turnaroundSample';

export type TurnaroundStatus = 'idle' | 'loading' | 'ready' | 'error';

/** How the current view was changed: the viewer buttons, the arrow keys, the mouse wheel or a direction chip. */
export type TurnaroundInputKind = 'button' | 'key' | 'wheel' | 'select';

export interface TurnaroundInput {
  seq: number;
  kind: TurnaroundInputKind;
  /** Button id, key name or wheel sign, for the record. */
  detail: string;
  delta: number;
  from: TurnaroundDirection;
  to: TurnaroundDirection;
  at: number;
}

export interface TurnaroundExportCell extends SheetCell {
  /** SHA-256 of the raw RGBA cell cut back out of the encoded PNG. */
  hash: string;
  matchesView: boolean;
}

export interface TurnaroundExportRecord {
  name: string;
  mime: string;
  byteLength: number;
  layout: SheetLayoutId;
  columns: number;
  rows: number;
  width: number;
  height: number;
  cellW: number;
  cellH: number;
  cells: TurnaroundExportCell[];
  /** True when every cell of the decoded download equals its viewer view, pixel for pixel. */
  cellsMatchViews: boolean;
  completedAt: number;
}

const INPUT_LOG_LIMIT = 64;

interface TurnaroundState {
  status: TurnaroundStatus;
  error: string | null;
  turnaround: TurnaroundSet | null;
  index: number;
  layout: SheetLayoutId;
  inputs: TurnaroundInput[];
  exportBusy: boolean;
  exportError: string | null;
  lastExport: TurnaroundExportRecord | null;
  exportCount: number;
  loadSample: () => Promise<void>;
  /** Puts an already built set (for example a generated one) into the viewer, starting at N. */
  showSet: (turnaround: TurnaroundSet) => void;
  step: (delta: -1 | 1, kind: TurnaroundInputKind, detail: string) => void;
  select: (index: number, kind: TurnaroundInputKind, detail: string) => void;
  setLayout: (layout: SheetLayoutId) => void;
  exportSheet: () => Promise<ExportFile | null>;
}

let client: WorkerClient | null = null;
let sampleCache: TurnaroundSet | null = null;
let loadSeq = 0;
let inputSeq = 0;

export function turnaroundPipeline(): WorkerClient {
  client ??= createPipelineClient();
  return client;
}

function moveTo(state: TurnaroundState, to: number, delta: number, kind: TurnaroundInputKind, detail: string): Partial<TurnaroundState> {
  const from = state.index;
  const record: TurnaroundInput = {
    seq: ++inputSeq,
    kind,
    detail,
    delta,
    from: TURNAROUND_DIRECTIONS[from]!,
    to: TURNAROUND_DIRECTIONS[to]!,
    at: Date.now(),
  };
  return { index: to, inputs: [...state.inputs, record].slice(-INPUT_LOG_LIMIT) };
}

export function turnaroundBaseName(set: TurnaroundSet, layout: SheetLayoutId): string {
  if (set.source.kind === 'generated') {
    return safeFileStem(`${set.source.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')}-${layout}`);
  }
  const character = set.source.name.split(' - ')[0] ?? set.source.name;
  return safeFileStem(`${character.toLowerCase().replace(/\s+/g, '-')}-turnaround-${layout}`);
}

async function verifyDownload(set: TurnaroundSet, file: ExportFile, layout: SheetLayoutId): Promise<TurnaroundExportRecord> {
  const spec = SHEET_LAYOUTS[layout];
  const bytes = file.bytes.slice();
  const { image } = await turnaroundPipeline().call('decode', { bytes }, [bytes.buffer]);
  const width = spec.columns * set.cell.w;
  const height = spec.rows * set.cell.h;
  if (image.width !== width || image.height !== height) {
    throw new Error(`The exported sheet is ${image.width}x${image.height}, but a ${layout} sheet of ${set.cell.w}x${set.cell.h} cells is ${width}x${height}.`);
  }
  const layoutCells = sheetCells(layout, set.cell);
  const crops = await turnaroundPipeline().call('extractFrames', { image, boxes: layoutCells.map(({ x, y, w, h }) => ({ x, y, w, h })) });
  const cells = await Promise.all(
    layoutCells.map(async (cell, index): Promise<TurnaroundExportCell> => {
      const hash = await rgbaHash(crops[index]!);
      return { ...cell, hash, matchesView: hash === set.views[index]!.hash };
    }),
  );
  return {
    name: file.name,
    mime: file.mime,
    byteLength: file.bytes.byteLength,
    layout,
    columns: spec.columns,
    rows: spec.rows,
    width,
    height,
    cellW: set.cell.w,
    cellH: set.cell.h,
    cells,
    cellsMatchViews: cells.every((cell) => cell.matchesView),
    completedAt: Date.now(),
  };
}

export const useTurnaround = create<TurnaroundState>((set, get) => ({
  status: 'idle',
  error: null,
  turnaround: null,
  index: 0,
  layout: '8x1',
  inputs: [],
  exportBusy: false,
  exportError: null,
  lastExport: null,
  exportCount: 0,

  async loadSample() {
    const seq = ++loadSeq;
    if (sampleCache) {
      set({ status: 'ready', error: null, turnaround: sampleCache, index: 0, lastExport: null, exportError: null });
      return;
    }
    set({ status: 'loading', error: null });
    try {
      const turnaround = await buildSampleTurnaround({ client: turnaroundPipeline() });
      sampleCache = turnaround;
      if (seq !== loadSeq) return;
      set({ status: 'ready', error: null, turnaround, index: 0, lastExport: null, exportError: null });
    } catch (error) {
      if (seq !== loadSeq) return;
      set({ status: 'error', error: messageOf(error) });
    }
  },

  showSet(turnaround) {
    loadSeq += 1;
    set({ status: 'ready', error: null, turnaround, index: 0, lastExport: null, exportError: null });
  },

  step(delta, kind, detail) {
    const state = get();
    if (!state.turnaround) return;
    set(moveTo(state, stepIndex(state.index, delta), delta, kind, detail));
  },

  select(index, kind, detail) {
    const state = get();
    if (!state.turnaround || index < 0 || index >= TURNAROUND_DIRECTIONS.length || index === state.index) return;
    set(moveTo(state, index, index - state.index, kind, detail));
  },

  setLayout(layout) {
    set({ layout });
  },

  async exportSheet() {
    const state = get();
    const turnaround = state.turnaround;
    if (!turnaround || state.exportBusy) return null;
    const { layout } = state;
    set({ exportBusy: true, exportError: null });
    try {
      const clips: ExportClip[] = turnaround.views.map((view) => ({ name: view.direction, fps: 1, loop: false, frames: [view.image] }));
      const file = await exportClient().call('exportFile', {
        kind: 'sheet',
        clips,
        baseName: turnaroundBaseName(turnaround, layout),
        columns: SHEET_LAYOUTS[layout].columns,
      });
      triggerFileDownload(file);
      const record = await verifyDownload(turnaround, file, layout);
      if (get().turnaround === turnaround) {
        set((current) => ({ exportBusy: false, lastExport: record, exportCount: current.exportCount + 1 }));
      } else {
        set({ exportBusy: false });
      }
      return file;
    } catch (error) {
      set({ exportBusy: false, exportError: messageOf(error) });
      return null;
    }
  },
}));

export function resetTurnaround(): void {
  loadSeq += 1;
  sampleCache = null;
  inputSeq = 0;
  client?.terminate();
  client = null;
  useTurnaround.setState({
    status: 'idle',
    error: null,
    turnaround: null,
    index: 0,
    layout: '8x1',
    inputs: [],
    exportBusy: false,
    exportError: null,
    lastExport: null,
    exportCount: 0,
  });
}

/** `window.__studio.turnaround`: the current direction, the eight ordered views (hashes, no pixels), the input log and the last export. */
export function turnaroundSnapshot() {
  const state = useTurnaround.getState();
  const turnaround = state.turnaround;
  const spec = SHEET_LAYOUTS[state.layout];
  return {
    status: state.status,
    error: state.error,
    source: turnaround ? turnaround.source : null,
    direction: turnaround ? TURNAROUND_DIRECTIONS[state.index] : null,
    index: turnaround ? state.index : null,
    directions: [...TURNAROUND_DIRECTIONS],
    count: turnaround ? turnaround.views.length : 0,
    cell: turnaround ? turnaround.cell : null,
    views: turnaround
      ? turnaround.views.map((view, index) => ({
          index,
          direction: view.direction,
          sheetIndex: view.sheetIndex,
          sourceBox: view.sourceBox,
          bounds: view.bounds,
          width: view.image.width,
          height: view.image.height,
          hash: view.hash,
        }))
      : [],
    sheet: {
      layout: state.layout,
      columns: spec.columns,
      rows: spec.rows,
      width: turnaround ? spec.columns * turnaround.cell.w : null,
      height: turnaround ? spec.rows * turnaround.cell.h : null,
      cells: turnaround ? sheetCells(state.layout, turnaround.cell) : [],
    },
    inputs: state.inputs,
    export: {
      busy: state.exportBusy,
      error: state.exportError,
      count: state.exportCount,
      last: state.lastExport,
    },
  };
}
