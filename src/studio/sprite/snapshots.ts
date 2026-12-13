import { useAnchorFlow } from './anchorFlow';
import { useSprite } from './spriteStore';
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

function clipView(clip: EditorClip) {
  return {
    id: clip.id,
    name: clip.name,
    fps: clip.fps,
    loop: clip.loop,
    requestedCount: clip.requestedCount,
    frameCount: clip.frameAssetIds.length,
    stripAssetId: clip.stripAssetId,
    boxes: clip.boxes,
    manualBoxes: clip.manualBoxes,
    frameAssetIds: clip.frameAssetIds,
    frameHashes: clip.frameHashes,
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
  const active = state.clips.find((clip) => clip.id === state.preview.activeClipId) ?? null;
  const { generation } = flow;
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
      generation: {
        busy: generation.status === 'running',
        status: generation.status,
        attempts: generation.attempts,
        lastPrompt: generation.lastPrompt,
        startedAt: generation.startedAt,
        finishedAt: generation.finishedAt,
        failure: generation.failure,
      },
    },
    strip: state.strips.length
      ? { sources: state.strips.map((strip) => ({ assetId: strip.assetId, sampleId: strip.sampleId ?? null, width: strip.image.width, height: strip.image.height, hash: strip.hash })) }
      : null,
    slices: null,
    align: state.alignment,
    clips: state.clips.map(clipView),
    preview: {
      clip: active?.name ?? null,
      frameIndex: 0,
      fps: state.preview.fps,
      playing: false,
      loop: state.preview.loop,
    },
    history: { undoDepth: 0, redoDepth: 0 },
    ledger: { projectId: state.projectId, attempts: generation.log },
  };
}
