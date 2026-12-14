import { create } from 'zustand';
import type { ExportKind } from '../../shared/export/files';
import { DEFAULT_COLUMNS } from '../../shared/export/sheet';
import { clampExportColumns } from './exportPlan';

export interface ExportRecord {
  kind: ExportKind;
  name: string;
  mime: string;
  byteLength: number;
  baseName: string;
  columns: number | null;
  effectiveColumns: number | null;
  clipName: string | null;
  clipFps: number | null;
  clipLoop: boolean | null;
  frameCount: number;
  metaImage: string | null;
  clipSignature: string;
  durationMs: number;
  completedAt: number;
}

export interface ExportErrorState {
  kind: ExportKind;
  name: string;
  message: string;
}

interface ExportFlowState {
  projectId: string | null;
  customBaseName: string | null;
  columns: number;
  selectedClipId: string | null;
  busyKind: ExportKind | null;
  busyStartedAt: number | null;
  error: ExportErrorState | null;
  lastExport: ExportRecord | null;
  completed: Partial<Record<ExportKind, ExportRecord>>;
  downloadCount: number;
  syncProject: (projectId: string) => void;
  setCustomBaseName: (value: string | null) => void;
  setColumns: (columns: number) => void;
  selectClip: (clipId: string | null) => void;
  dismissError: () => void;
  reset: () => void;
}

function initialExportFlow() {
  return {
    projectId: null as string | null,
    customBaseName: null as string | null,
    columns: DEFAULT_COLUMNS,
    selectedClipId: null as string | null,
    busyKind: null as ExportKind | null,
    busyStartedAt: null as number | null,
    error: null as ExportErrorState | null,
    lastExport: null as ExportRecord | null,
    completed: {} as Partial<Record<ExportKind, ExportRecord>>,
    downloadCount: 0,
  };
}

/** Ephemeral UI state for the Export step (settings, worker busy state, and completed download receipts). */
export const useExportFlow = create<ExportFlowState>((set, get) => ({
  ...initialExportFlow(),
  syncProject(projectId) {
    if (get().projectId === projectId) return;
    set({
      ...initialExportFlow(),
      projectId,
    });
  },
  setCustomBaseName(value) {
    set({ customBaseName: value });
  },
  setColumns(columns) {
    set({ columns: clampExportColumns(columns) });
  },
  selectClip(clipId) {
    set({ selectedClipId: clipId });
  },
  dismissError() {
    set({ error: null });
  },
  reset() {
    set(initialExportFlow());
  },
}));

/** Returns export flow fields scoped to `projectId` so switching projects never leaks stale overrides or receipts. */
export function scopedExportFlow(projectId: string) {
  const flow = useExportFlow.getState();
  if (flow.projectId !== null && flow.projectId !== projectId) {
    return initialExportFlow();
  }
  return flow;
}
