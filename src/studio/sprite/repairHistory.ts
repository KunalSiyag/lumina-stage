import { create } from 'zustand';
import { cloneImage, type Box, type RgbaImage } from '../../shared/image/rgba';
import type { AlignmentSettings, PreviewSettings } from '../../shared/store/types';
import { cloneBoxes } from './boxOps';
import type { SliceState } from './stripFlow';
import type { EditorClip } from './types';

export const MAX_REPAIR_HISTORY = 50;

export type RepairCommandOrigin = 'local' | 'repair';

export interface RepairSnapshot {
  stripAssetId: string;
  selectedStripId: string | null;
  selectedCellIndex: number;
  selectedBox: Box;
  stripImage: RgbaImage;
  stripHash: string;
  slice: SliceState | null;
  clips: EditorClip[];
  alignment: AlignmentSettings;
  preview: PreviewSettings;
  saved: boolean;
}

export interface RepairHistoryEntry {
  id: string;
  origin: RepairCommandOrigin;
  label: string;
  stripAssetId: string;
  cellIndex: number;
  cellBox: Box;
  at: number;
  beforeStripHash: string;
  afterStripHash: string;
  beforeCellHash: string;
  afterCellHash: string;
  before: RepairSnapshot;
  after: RepairSnapshot;
}

export interface RepairHistorySummary {
  id: string;
  origin: RepairCommandOrigin;
  label: string;
  stripAssetId: string;
  cellIndex: number;
  cellBox: Box;
  at: number;
  beforeStripHash: string;
  afterStripHash: string;
  beforeCellHash: string;
  afterCellHash: string;
}

export function cloneSliceState(slice: SliceState | null | undefined): SliceState | null {
  if (!slice) return null;
  return {
    state: slice.state,
    result: slice.result ? { ...slice.result, boxes: cloneBoxes(slice.result.boxes) } : null,
    autoFrames: slice.autoFrames.map(cloneImage),
    autoFrameHashes: [...slice.autoFrameHashes],
    manualBoxes: slice.manualBoxes ? cloneBoxes(slice.manualBoxes) : null,
    frames: slice.frames.map(cloneImage),
    frameHashes: [...slice.frameHashes],
    alpha: slice.alpha ? { ...slice.alpha, bounds: slice.alpha.bounds ? { ...slice.alpha.bounds } : null } : null,
    error: slice.error,
  };
}

export function cloneEditorClip(clip: EditorClip): EditorClip {
  return {
    ...clip,
    boxes: cloneBoxes(clip.boxes),
    manualBoxes: clip.manualBoxes ? cloneBoxes(clip.manualBoxes) : null,
    frameAssetIds: [...clip.frameAssetIds],
    frames: clip.frames.map(cloneImage),
    frameHashes: [...clip.frameHashes],
    sourceFrames: clip.sourceFrames ? clip.sourceFrames.map(cloneImage) : undefined,
    footYs: clip.footYs ? [...clip.footYs] : undefined,
    outputHeights: clip.outputHeights ? [...clip.outputHeights] : undefined,
  };
}

export function cloneRepairSnapshot(snapshot: RepairSnapshot): RepairSnapshot {
  return {
    stripAssetId: snapshot.stripAssetId,
    selectedStripId: snapshot.selectedStripId,
    selectedCellIndex: snapshot.selectedCellIndex,
    selectedBox: { ...snapshot.selectedBox },
    stripImage: cloneImage(snapshot.stripImage),
    stripHash: snapshot.stripHash,
    slice: cloneSliceState(snapshot.slice),
    clips: snapshot.clips.map(cloneEditorClip),
    alignment: structuredClone(snapshot.alignment),
    preview: { ...snapshot.preview },
    saved: snapshot.saved,
  };
}

function summarize(entry: RepairHistoryEntry): RepairHistorySummary {
  return {
    id: entry.id,
    origin: entry.origin,
    label: entry.label,
    stripAssetId: entry.stripAssetId,
    cellIndex: entry.cellIndex,
    cellBox: { ...entry.cellBox },
    at: entry.at,
    beforeStripHash: entry.beforeStripHash,
    afterStripHash: entry.afterStripHash,
    beforeCellHash: entry.beforeCellHash,
    afterCellHash: entry.afterCellHash,
  };
}

interface RepairHistoryStore {
  undoStack: RepairHistoryEntry[];
  redoStack: RepairHistoryEntry[];
  push: (entry: RepairHistoryEntry) => void;
  popUndo: () => RepairHistoryEntry | null;
  popRedo: () => RepairHistoryEntry | null;
  reset: () => void;
}

/** Shared local undo/redo history for both local cell edits and committed remote masked repairs. */
export const useRepairHistory = create<RepairHistoryStore>((set, get) => ({
  undoStack: [],
  redoStack: [],
  push(entry) {
    set((state) => {
      const next = [...state.undoStack, entry];
      const trimmed = next.length > MAX_REPAIR_HISTORY ? next.slice(next.length - MAX_REPAIR_HISTORY) : next;
      return { undoStack: trimmed, redoStack: [] };
    });
  },
  popUndo() {
    const { undoStack, redoStack } = get();
    if (undoStack.length === 0) return null;
    const entry = undoStack[undoStack.length - 1]!;
    set({ undoStack: undoStack.slice(0, -1), redoStack: [...redoStack, entry] });
    return entry;
  },
  popRedo() {
    const { undoStack, redoStack } = get();
    if (redoStack.length === 0) return null;
    const entry = redoStack[redoStack.length - 1]!;
    set({ undoStack: [...undoStack, entry], redoStack: redoStack.slice(0, -1) });
    return entry;
  },
  reset() {
    set({ undoStack: [], redoStack: [] });
  },
}));

export function historySnapshot() {
  const { undoStack, redoStack } = useRepairHistory.getState();
  const last = undoStack.length > 0 ? summarize(undoStack[undoStack.length - 1]!) : null;
  return {
    undoDepth: undoStack.length,
    redoDepth: redoStack.length,
    canUndo: undoStack.length > 0,
    canRedo: redoStack.length > 0,
    lastCommand: last,
    undoStack: undoStack.map(summarize),
    redoStack: redoStack.map(summarize),
  };
}
