import { resolveBoxes, validateBoxes } from '../../shared/pipeline/slice';
import { boxesEqual, cloneBoxes } from './boxOps';
import { useEditorFlow } from './editorFlow';
import type { GenerationState } from './failure';
import type { SpriteProjectState } from './types';
import { sliceView } from './stripSlicing';
import { useStripFlow } from './stripFlow';

export function generationView(generation: GenerationState) {
  return {
    busy: generation.status === 'running',
    status: generation.status,
    attempts: generation.attempts,
    lastPrompt: generation.lastPrompt,
    startedAt: generation.startedAt,
    finishedAt: generation.finishedAt,
    failure: generation.failure,
  };
}

function sliceSummary(assetId: string) {
  const slice = sliceView(assetId);
  const result = slice?.result ?? null;
  return {
    assetId,
    state: slice?.state ?? 'pending',
    mode: slice?.mode ?? 'auto',
    status: result?.status ?? null,
    requested: result?.requested ?? null,
    found: result?.found ?? null,
    message: result?.message ?? null,
    boxes: result?.boxes ?? [],
    autoBoxes: slice?.autoBoxes ?? [],
    manualBoxes: slice?.manualBoxes ? cloneBoxes(slice.manualBoxes) : null,
    frameCount: slice?.frames.length ?? 0,
    frameHashes: slice?.frameHashes ?? [],
    rows: result?.rows ?? null,
    partsMerged: result?.partsMerged ?? null,
    specksDropped: result?.specksDropped ?? null,
    strays: result?.strays ?? null,
    alpha: slice?.alpha ?? null,
    error: slice?.error ?? null,
  };
}

function editorSummary(state: SpriteProjectState) {
  const editor = useEditorFlow.getState();
  const target = editor.target;
  const strip = target ? state.strips.find((entry) => entry.assetId === target.stripAssetId) ?? null : null;
  const clip = target?.kind === 'clip' ? state.clips.find((entry) => entry.id === target.clipId) ?? null : null;
  const stripSlice = target ? sliceView(target.stripAssetId) : null;

  const appliedBoxes =
    target?.kind === 'clip' && clip
      ? resolveBoxes(clip.boxes, clip.manualBoxes)
      : (stripSlice?.result?.boxes ?? []);
  const manualApplied =
    target?.kind === 'clip' && clip
      ? clip.manualBoxes !== null
      : (stripSlice?.manualBoxes !== null && stripSlice?.manualBoxes !== undefined);
  const issues = strip ? validateBoxes(editor.draftBoxes, strip.image.width, strip.image.height) : [];

  return {
    targetKind: target?.kind ?? null,
    targetId: target ? (target.kind === 'clip' ? target.clipId : target.stripAssetId) : null,
    stripAssetId: target?.stripAssetId ?? null,
    stripWidth: strip?.image.width ?? null,
    stripHeight: strip?.image.height ?? null,
    draftBoxes: cloneBoxes(editor.draftBoxes),
    appliedBoxes: cloneBoxes(appliedBoxes),
    manualApplied,
    selectedIndex: editor.selectedIndex,
    tool: editor.tool,
    dirty: target !== null && !boxesEqual(editor.draftBoxes, appliedBoxes),
    issues,
    busy: editor.busy !== null,
    error: editor.error,
  };
}

/** `window.__studio.sprite.strip`: strips held by the project and the state of the strip step. No pixels, no key. */
export function stripSnapshot(state: SpriteProjectState) {
  const flow = useStripFlow.getState();
  const guide = flow.guide;
  return {
    activeId: state.activeStripId,
    sources: state.strips.map((strip) => ({
      assetId: strip.assetId,
      sampleId: strip.sampleId ?? null,
      origin: strip.origin,
      label: strip.label,
      fileName: strip.fileName ?? null,
      prompt: strip.prompt ?? null,
      width: strip.image.width,
      height: strip.image.height,
      hash: strip.hash,
      requestedCount: strip.requestedCount,
    })),
    busy: flow.busy,
    importError: flow.importError,
    notice: flow.notice,
    prompt: flow.prompt,
    frameCount: flow.frameCount,
    request: flow.lastRequest,
    guide: guide
      ? {
          frameCount: guide.guide.frameCount,
          aspectRatio: guide.guide.aspectRatio,
          width: guide.guide.image.width,
          height: guide.guide.image.height,
          hash: guide.hash,
          cells: guide.guide.cells,
          groundY: guide.guide.groundY,
        }
      : null,
    generation: generationView(flow.generation),
  };
}

/** `window.__studio.sprite.slices`: what the slicer or manual editor produced for each strip, plus active editor state. */
export function slicesSnapshot(state: SpriteProjectState) {
  const items = state.strips.map((strip) => sliceSummary(strip.assetId));
  return {
    activeId: state.activeStripId,
    active: items.find((item) => item.assetId === state.activeStripId) ?? null,
    items,
    editor: editorSummary(state),
  };
}
