import { resolveBoxes } from '../../shared/pipeline/slice';
import { useAnchorFlow } from './anchorFlow';
import { useEditorFlow } from './editorFlow';
import { scopedExportFlow } from './exportFlow';
import { buildExportPlan, staleSheetCoupledKinds } from './exportPlan';
import { persistedLedgerSnapshot } from './ledgerStore';
import { clampFrameIndex } from './previewClock';
import { usePreviewFlow } from './previewFlow';
import { useRepairFlow } from './repairFlow';
import { historySnapshot } from './repairHistory';
import { useSprite } from './spriteStore';
import { sliceView } from './stripSlicing';
import { generationView, slicesSnapshot, stripSnapshot } from './stripSnapshot';
import { useStripFlow } from './stripFlow';
import type { AnchorCandidate, ApprovedAnchor, EditorClip } from './types';

function imageView(entry: AnchorCandidate | ApprovedAnchor) {
  return {
    source: entry.source,
    label: entry.label,
    sampleId: entry.sampleId ?? null,
    fileName: entry.fileName ?? null,
    prompt: entry.prompt ?? null,
    width: entry.image.width,
    height: entry.image.height,
    hash: entry.hash,
    stats: entry.stats,
  };
}

function footSpreadOf(footYs: readonly number[] | undefined): number | null {
  if (!footYs) return null;
  const visible = footYs.filter((y) => y >= 0);
  if (visible.length === 0) return null;
  return Math.max(...visible) - Math.min(...visible);
}

function clipView(clip: EditorClip) {
  const first = clip.frames[0];
  return {
    id: clip.id,
    name: clip.name,
    fps: clip.fps,
    loop: clip.loop,
    requestedCount: clip.requestedCount,
    frameCount: clip.frameAssetIds.length,
    singleFrame: clip.frameAssetIds.length === 1,
    stripAssetId: clip.stripAssetId,
    boxes: clip.boxes,
    manualBoxes: clip.manualBoxes,
    effectiveBoxes: resolveBoxes(clip.boxes, clip.manualBoxes),
    frameAssetIds: clip.frameAssetIds,
    frameHashes: clip.frameHashes,
    cell: first ? { w: first.width, h: first.height } : null,
    scale: clip.scale ?? null,
    referenceHeight: clip.referenceHeight ?? null,
    footYs: clip.footYs ?? [],
    footSpread: footSpreadOf(clip.footYs),
    outputHeights: clip.outputHeights ?? [],
  };
}

/** `window.__studio.project` (architecture.md §13): the project being edited. */
export function projectSnapshot() {
  const { projectId, name, clips, saved } = useSprite.getState();
  return {
    id: projectId,
    name,
    kind: 'sprite' as const,
    clipCount: clips.length,
    frameCount: clips.reduce((total, clip) => total + clip.frameAssetIds.length, 0),
    saved,
  };
}

/** `window.__studio.sprite`: ids, sizes, hashes and settings of the project in progress. Never pixels, never the key. */
export function spriteSnapshot() {
  const state = useSprite.getState();
  const flow = useAnchorFlow.getState();
  const stripFlow = useStripFlow.getState();
  const editorFlow = useEditorFlow.getState();
  const previewFlow = usePreviewFlow.getState();
  const repairFlow = useRepairFlow.getState();
  const repairStripId = repairFlow.selectedStripId ?? state.activeStripId ?? state.strips[0]?.assetId ?? null;
  const repairSlice = repairStripId ? sliceView(repairStripId) : null;
  const repairBoxes = repairSlice?.result?.boxes ?? [];
  const repairCellIndex =
    repairFlow.selectedCellIndex !== null && repairFlow.selectedCellIndex >= 0 && repairFlow.selectedCellIndex < repairBoxes.length
      ? repairFlow.selectedCellIndex
      : repairBoxes.length > 0
        ? 0
        : null;
  const repairBox = repairCellIndex !== null ? (repairBoxes[repairCellIndex] ?? null) : null;
  const maskPreview = repairFlow.maskPreview;
  const active = state.clips.find((clip) => clip.id === state.preview.activeClipId) ?? state.clips[0] ?? null;
  const activeFrameCount = active?.frames.length ?? 0;
  const previewFrameIndex = active && previewFlow.clipId === active.id ? clampFrameIndex(previewFlow.frameIndex, activeFrameCount) : 0;
  const { generation } = flow;
  const { alignment } = state;
  const cell = alignment.cell;
  const consistentCell =
    state.clips.length === 0 ||
    (cell !== null && state.clips.every((clip) => clip.frames.length > 0 && clip.frames.every((frame) => frame.width === cell.w && frame.height === cell.h)));

  return {
    step: state.step,
    projectId: state.projectId,
    name: state.name,
    origin: state.origin,
    anchor: {
      approved: state.anchor
        ? { ...imageView(state.anchor), assetId: state.anchor.assetId, approvedAt: state.anchor.approvedAt }
        : null,
      approvedCount: state.anchor ? 1 : 0,
      approvals: state.anchorApprovals,
      candidate: state.candidate ? imageView(state.candidate) : null,
      busy: flow.busy,
      importError: flow.importError,
      prompt: flow.prompt,
      generation: generationView(generation),
    },
    strip: stripSnapshot(state),
    slices: slicesSnapshot(state),
    align: {
      ...alignment,
      pivotPx: cell ? { x: cell.w * alignment.pivot.x, y: cell.h * alignment.pivot.y } : null,
      baselineY: cell ? cell.h - 1 - alignment.baselineOffset : null,
      anchorHeight: state.anchor?.stats.bounds?.h ?? null,
      busy: editorFlow.busy === 'align',
      error: editorFlow.error,
      consistentCell,
    },
    clips: state.clips.map(clipView),
    preview: {
      clip: active?.name ?? null,
      clipId: active?.id ?? null,
      frameIndex: previewFrameIndex,
      frameCount: activeFrameCount,
      frameAssetId: active ? (active.frameAssetIds[previewFrameIndex] ?? null) : null,
      frameHash: active ? (active.frameHashes[previewFrameIndex] ?? null) : null,
      displayedFrameHash: previewFlow.displayedFrameHash,
      fps: active ? active.fps : state.preview.fps,
      playing: activeFrameCount > 0 ? previewFlow.playing : false,
      loop: active ? active.loop : state.preview.loop,
      cell: active?.frames[0] ? { w: active.frames[0].width, h: active.frames[0].height } : alignment.cell,
      background: previewFlow.background,
      zoom: previewFlow.zoom,
      showGuides: previewFlow.showGuides,
    },
    repair: {
      selectedStripId: repairStripId,
      selectedCellIndex: repairCellIndex,
      selectedBox: repairBox ? { ...repairBox } : null,
      includeAnchor: repairFlow.includeAnchor,
      prompt: repairFlow.prompt,
      busy: repairFlow.busy,
      localError: repairFlow.localError,
      notice: repairFlow.notice,
      mask: maskPreview
        ? {
            stripAssetId: maskPreview.stripAssetId,
            stripHash: maskPreview.stripHash,
            cellIndex: maskPreview.cellIndex,
            box: { ...maskPreview.box },
            width: maskPreview.image.width,
            height: maskPreview.image.height,
            hash: maskPreview.hash,
            inspection: maskPreview.inspection,
          }
        : null,
      request: repairFlow.lastRequest,
      returned: repairFlow.returned
        ? {
            width: repairFlow.returned.width,
            height: repairFlow.returned.height,
            mimeType: repairFlow.returned.mimeType,
            byteLength: repairFlow.returned.bytes.byteLength,
          }
        : null,
      generation: generationView(repairFlow.generation),
    },
    history: historySnapshot(),
    export: exportSnapshot(state),
    ledger: {
      projectId: state.projectId,
      attempts: [...generation.log, ...stripFlow.generation.log, ...repairFlow.generation.log].sort((a, b) => a.at - b.at),
      persisted: persistedLedgerSnapshot(state.projectId),
    },
  };
}

function exportSnapshot(state: ReturnType<typeof useSprite.getState>) {
  const flow = scopedExportFlow(state.projectId);
  const plan = buildExportPlan(state, {
    customBaseName: flow.customBaseName,
    columns: flow.columns,
    selectedClipId: flow.selectedClipId,
  });
  const stale = staleSheetCoupledKinds(flow.completed, plan);
  const completed: Record<string, (typeof flow.completed)[keyof typeof flow.completed]> = {};
  for (const [kind, record] of Object.entries(flow.completed)) {
    if (record) completed[kind] = { ...record };
  }
  return {
    ready: plan.ready,
    issue: plan.issue,
    baseName: plan.baseName,
    columns: plan.requestedColumns,
    layout: plan.layout
      ? { cols: plan.layout.columns, rows: plan.layout.rows, w: plan.layout.width, h: plan.layout.height }
      : null,
    totalFrames: plan.totalFrames,
    metaImage: plan.metaImage,
    clipOrder: plan.clipSummaries.map((entry) => entry.name),
    selectedClipId: plan.selectedClip?.id ?? null,
    selectedClipName: plan.selectedClip?.name ?? null,
    filenames: { ...plan.filenames },
    busy: flow.busyKind !== null,
    busyKind: flow.busyKind,
    consistentSheetAndJson: stale.length === 0,
    staleSheetKinds: stale,
    error: flow.error ? { ...flow.error } : null,
    lastExport: flow.lastExport ? { ...flow.lastExport } : null,
    completed,
    downloadCount: flow.downloadCount,
  };
}
