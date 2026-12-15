import { apngDelay } from '../../shared/export/apng';
import { safeFileStem, type ExportKind, type ExportRequest } from '../../shared/export/files';
import { gifDelayCs } from '../../shared/export/gif';
import { DEFAULT_COLUMNS, layoutSheet, type SheetLayout } from '../../shared/export/sheet';
import { ExportError, type ExportClip } from '../../shared/export/types';
import type { EditorClip, SpriteProjectState } from './types';

export const MIN_EXPORT_COLUMNS = 1;
export const MAX_EXPORT_COLUMNS = 64;
export const COLUMN_PRESETS = [2, 3, 4, 6, 8] as const;
export const SHEET_COUPLED_KINDS: readonly ExportKind[] = ['sheet', 'texturepacker', 'aseprite'];

export interface ExportClipSummary {
  id: string;
  name: string;
  frameCount: number;
  fps: number;
  loop: boolean;
  from: number;
  to: number;
}

export interface SelectedClipTiming {
  fps: number;
  loop: boolean;
  asepriteDurationMs: number;
  gifDelayCs: number;
  gifDelayMs: number;
  apngDelay: { num: number; den: number };
}

export interface ExportPlan {
  ready: boolean;
  issue: string | null;
  projectId: string;
  projectName: string;
  projectSaved: boolean;
  projectPersisted: boolean;
  baseName: string;
  requestedColumns: number;
  clips: ExportClip[];
  clipSummaries: ExportClipSummary[];
  clipSignature: string;
  totalFrames: number;
  emptyCells: number;
  layout: SheetLayout | null;
  metaImage: string;
  selectedClip: EditorClip | null;
  selectedExportClip: ExportClip | null;
  selectedClipMultiFrame: boolean;
  selectedTiming: SelectedClipTiming | null;
  filenames: Record<ExportKind, string | null>;
}

export interface ExportPlanOptions {
  customBaseName: string | null;
  columns: number;
  selectedClipId: string | null;
}

export interface ExportConsistencyEntry {
  kind: ExportKind;
  name: string;
  baseName: string;
  columns: number | null;
  effectiveColumns: number | null;
  clipSignature: string;
}

/** Derives a lowercase kebab-case safe filename stem from a project name (never empty). */
export function defaultBaseName(projectName: string): string {
  const dashed = projectName
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '-');
  const safe = safeFileStem(dashed)
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
  return safe === '' ? 'sprite' : safeFileStem(safe);
}

/** Resolves the shared `baseName` stem used across all six universal writers. */
export function resolveBaseName(customBaseName: string | null, projectName: string): string {
  if (customBaseName !== null) return safeFileStem(customBaseName);
  return defaultBaseName(projectName);
}

/** Clamps sheet column input to a safe positive integer. */
export function clampExportColumns(value: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_COLUMNS;
  return Math.min(MAX_EXPORT_COLUMNS, Math.max(MIN_EXPORT_COLUMNS, Math.trunc(value)));
}

/**
 * Picks the clip targeted by GIF and APNG exports:
 * - explicit user choice in the Export step if still present
 * - else the active preview clip when it has multiple frames
 * - else the first multi-frame clip in project order
 * - else the active preview clip or first exportable clip
 */
export function resolveSelectedClip(
  clips: readonly EditorClip[],
  explicitClipId: string | null,
  previewActiveClipId: string | null,
): EditorClip | null {
  const exportable = clips.filter((clip) => clip.frames.length > 0);
  if (exportable.length === 0) return null;

  if (explicitClipId) {
    const explicit = exportable.find((clip) => clip.id === explicitClipId);
    if (explicit) return explicit;
  }

  const previewClip = previewActiveClipId ? exportable.find((clip) => clip.id === previewActiveClipId) ?? null : null;
  if (previewClip && previewClip.frames.length > 1) return previewClip;

  const firstMultiFrame = exportable.find((clip) => clip.frames.length > 1);
  if (firstMultiFrame) return firstMultiFrame;

  return previewClip ?? exportable[0] ?? null;
}

function toExportClip(clip: EditorClip): ExportClip {
  return {
    name: clip.name,
    fps: clip.fps,
    loop: clip.loop,
    frames: clip.frames,
  };
}

function buildClipSignature(clips: readonly EditorClip[]): string {
  return clips.map((clip) => `${clip.name}:${clip.frames.length}:${clip.fps}:${clip.loop ? 1 : 0}`).join('|');
}

/** Computes the exact shared layout, filenames, clip ranges, and selected-clip timing for the Export step. */
export function buildExportPlan(
  state: Pick<SpriteProjectState, 'projectId' | 'name' | 'saved' | 'persisted' | 'clips' | 'alignment' | 'preview'>,
  options: ExportPlanOptions,
): ExportPlan {
  const requestedColumns = clampExportColumns(options.columns);
  const baseName = resolveBaseName(options.customBaseName, state.name);
  const metaImage = `${baseName}.png`;

  const exportable = state.clips.filter((clip) => clip.frames.length > 0);
  const selectedClip = resolveSelectedClip(exportable, options.selectedClipId, state.preview.activeClipId);
  const selectedExportClip = selectedClip ? toExportClip(selectedClip) : null;
  const selectedClipStem = selectedClip ? safeFileStem(selectedClip.name) : null;

  const filenames: Record<ExportKind, string | null> = {
    sheet: exportable.length > 0 ? `${baseName}.png` : null,
    texturepacker: exportable.length > 0 ? `${baseName}.json` : null,
    aseprite: exportable.length > 0 ? `${baseName}-aseprite.json` : null,
    zip: exportable.length > 0 ? `${baseName}-frames.zip` : null,
    gif: selectedClipStem ? `${baseName}-${selectedClipStem}.gif` : null,
    apng: selectedClipStem ? `${baseName}-${selectedClipStem}.png` : null,
    godot: exportable.length > 0 ? `${baseName}-godot.zip` : null,
  };

  let selectedTiming: SelectedClipTiming | null = null;
  if (selectedClip) {
    try {
      const delayCs = gifDelayCs(selectedClip.fps);
      selectedTiming = {
        fps: selectedClip.fps,
        loop: selectedClip.loop,
        asepriteDurationMs: Math.round(1000 / selectedClip.fps),
        gifDelayCs: delayCs,
        gifDelayMs: delayCs * 10,
        apngDelay: apngDelay(selectedClip.fps),
      };
    } catch {
      selectedTiming = null;
    }
  }

  const exportClips = exportable.map(toExportClip);
  const totalFrames = exportable.reduce((sum, clip) => sum + clip.frames.length, 0);
  const clipSignature = buildClipSignature(exportable);

  if (exportable.length === 0) {
    return {
      ready: false,
      issue: null,
      projectId: state.projectId,
      projectName: state.name,
      projectSaved: state.saved && state.persisted,
      projectPersisted: state.persisted,
      baseName,
      requestedColumns,
      clips: [],
      clipSummaries: [],
      clipSignature,
      totalFrames: 0,
      emptyCells: 0,
      layout: null,
      metaImage,
      selectedClip: null,
      selectedExportClip: null,
      selectedClipMultiFrame: false,
      selectedTiming: null,
      filenames,
    };
  }

  let layout: SheetLayout | null = null;
  let issue: string | null = null;
  try {
    layout = layoutSheet(exportClips, { columns: requestedColumns });
  } catch (error) {
    issue = error instanceof Error ? error.message : String(error);
  }

  const clipSummaries: ExportClipSummary[] = layout
    ? layout.clips.map((entry, idx) => ({
        id: exportable[idx]!.id,
        name: entry.name,
        frameCount: entry.to - entry.from + 1,
        fps: entry.fps,
        loop: entry.loop,
        from: entry.from,
        to: entry.to,
      }))
    : exportable.map((clip) => ({
        id: clip.id,
        name: clip.name,
        frameCount: clip.frames.length,
        fps: clip.fps,
        loop: clip.loop,
        from: 0,
        to: clip.frames.length - 1,
      }));

  const emptyCells = layout ? layout.columns * layout.rows - layout.frames.length : 0;

  return {
    ready: layout !== null && selectedExportClip !== null,
    issue,
    projectId: state.projectId,
    projectName: state.name,
    projectSaved: state.saved && state.persisted,
    projectPersisted: state.persisted,
    baseName,
    requestedColumns,
    clips: exportClips,
    clipSummaries,
    clipSignature,
    totalFrames,
    emptyCells,
    layout,
    metaImage,
    selectedClip,
    selectedExportClip,
    selectedClipMultiFrame: (selectedClip?.frames.length ?? 0) > 1,
    selectedTiming,
    filenames,
  };
}

/** Assembles the exact worker request for one of the six universal export kinds. */
export function buildExportRequest(kind: ExportKind, plan: ExportPlan): ExportRequest {
  if (!plan.ready || !plan.layout) {
    throw new ExportError(plan.issue ?? 'Align at least one clip before exporting.');
  }
  switch (kind) {
    case 'sheet':
    case 'texturepacker':
    case 'aseprite':
    case 'godot':
      return {
        kind,
        clips: plan.clips,
        baseName: plan.baseName,
        columns: plan.requestedColumns,
      };
    case 'zip':
      return {
        kind: 'zip',
        clips: plan.clips,
        baseName: plan.baseName,
      };
    case 'gif':
    case 'apng': {
      if (!plan.selectedExportClip) throw new ExportError('Select a clip before exporting an animation.');
      return {
        kind,
        clip: plan.selectedExportClip,
        baseName: plan.baseName,
      };
    }
  }
}

/**
 * Checks whether every completed sheet / TexturePacker / Aseprite download matches the current
 * `baseName`, effective `columns`, and clip layout so JSON `meta.image` and rectangles stay paired with the PNG sheet.
 */
export function staleSheetCoupledKinds(
  completed: Partial<Record<ExportKind, ExportConsistencyEntry>>,
  plan: Pick<ExportPlan, 'baseName' | 'layout' | 'clipSignature'>,
): ExportKind[] {
  if (!plan.layout) return [];
  const stale: ExportKind[] = [];
  for (const kind of SHEET_COUPLED_KINDS) {
    const entry = completed[kind];
    if (!entry) continue;
    const matchesBase = entry.baseName === plan.baseName;
    const matchesCols = entry.effectiveColumns === plan.layout.columns;
    const matchesClips = entry.clipSignature === plan.clipSignature;
    if (!matchesBase || !matchesCols || !matchesClips) {
      stale.push(kind);
    }
  }
  return stale;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
