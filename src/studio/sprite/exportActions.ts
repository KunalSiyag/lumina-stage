import type { ExportFile, ExportKind } from '../../shared/export/files';
import { exportClient, triggerFileDownload } from './exportClient';
import { scopedExportFlow, useExportFlow, type ExportRecord } from './exportFlow';
import { buildExportPlan, buildExportRequest, SHEET_COUPLED_KINDS } from './exportPlan';
import { messageOf } from './failure';
import { useSprite } from './spriteStore';

export const EXPORT_KIND_LABELS: Record<ExportKind, string> = {
  sheet: 'Uniform-grid PNG sheet',
  texturepacker: 'TexturePacker JSON',
  aseprite: 'Aseprite JSON',
  zip: 'Individual-frame ZIP',
  gif: 'Animated GIF',
  apng: 'Lossless APNG',
  godot: 'Godot 4 sprite bundle',
};

/**
 * Encodes one of the six universal export artifacts off the UI thread through `createExportClient()`
 * and triggers a native browser download. Only one export runs at a time so busy states stay clear.
 */
export async function runProjectExport(kind: ExportKind): Promise<ExportFile | null> {
  const rawFlow = useExportFlow.getState();
  if (rawFlow.busyKind !== null) return null;

  const sprite = useSprite.getState();
  const originProjectId = sprite.projectId;
  if (rawFlow.projectId !== originProjectId) {
    useExportFlow.getState().syncProject(originProjectId);
  }
  const flow = scopedExportFlow(originProjectId);

  const plan = buildExportPlan(sprite, {
    customBaseName: flow.customBaseName,
    columns: flow.columns,
    selectedClipId: flow.selectedClipId,
  });

  let request;
  try {
    request = buildExportRequest(kind, plan);
  } catch (error) {
    useExportFlow.setState({
      projectId: originProjectId,
      error: {
        kind,
        name: error instanceof Error ? error.name : 'ExportError',
        message: messageOf(error),
      },
    });
    return null;
  }

  const startedAt = Date.now();
  useExportFlow.setState({
    projectId: originProjectId,
    busyKind: kind,
    busyStartedAt: startedAt,
    error: null,
  });

  try {
    const file = await exportClient().call('exportFile', request);
    triggerFileDownload(file);

    const completedAt = Date.now();
    const isSheetCoupled = SHEET_COUPLED_KINDS.includes(kind);
    const isClipAnim = kind === 'gif' || kind === 'apng';
    const record: ExportRecord = {
      kind,
      name: file.name,
      mime: file.mime,
      byteLength: file.bytes.byteLength,
      baseName: plan.baseName,
      columns: isSheetCoupled ? plan.requestedColumns : null,
      effectiveColumns: isSheetCoupled ? (plan.layout?.columns ?? null) : null,
      clipName: isClipAnim ? (plan.selectedClip?.name ?? null) : null,
      clipFps: isClipAnim ? (plan.selectedClip?.fps ?? null) : null,
      clipLoop: isClipAnim ? (plan.selectedClip?.loop ?? null) : null,
      frameCount: isClipAnim ? (plan.selectedClip?.frames.length ?? 0) : plan.totalFrames,
      metaImage: isSheetCoupled ? plan.metaImage : null,
      clipSignature: plan.clipSignature,
      durationMs: Math.max(0, completedAt - startedAt),
      completedAt,
    };

    if (useSprite.getState().projectId === originProjectId) {
      useExportFlow.setState((state) => ({
        projectId: originProjectId,
        busyKind: null,
        busyStartedAt: null,
        lastExport: record,
        completed: { ...state.completed, [kind]: record },
        downloadCount: state.downloadCount + 1,
      }));
    }
    return file;
  } catch (error) {
    if (useSprite.getState().projectId === originProjectId) {
      useExportFlow.setState({
        projectId: originProjectId,
        busyKind: null,
        busyStartedAt: null,
        error: {
          kind,
          name: error instanceof Error ? error.name : 'Error',
          message: messageOf(error),
        },
      });
    }
    return null;
  } finally {
    const cur = useExportFlow.getState();
    if (cur.busyKind === kind && cur.busyStartedAt === startedAt) {
      useExportFlow.setState({ busyKind: null, busyStartedAt: null });
    }
  }
}
