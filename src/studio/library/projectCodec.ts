import { encodePng } from '../../shared/export/png';
import { rgbaHash } from '../../shared/image/hash';
import { cloneImage, type RgbaImage } from '../../shared/image/rgba';
import { resizeRgba } from '../../shared/image/resize';
import { describeResult } from '../../shared/pipeline/slice';
import type { WorkerClient } from '../../shared/pipeline/workers';
import {
  THUMBNAIL_MAX_EDGE,
  createThumbnail,
  type AssetInput,
  type AssetRecord,
  type Box,
  type JsonValue,
  type LoadedProject,
  type SpriteProject,
} from '../../shared/store';
import type { SampleSpriteProject } from '../samples/sampleProject';
import { cloneBoxes } from '../sprite/boxOps';
import type { EditorTarget } from '../sprite/editorFlow';
import { pipelineClient, touchesEdge } from '../sprite/pipeline';
import type { PreviewBackdrop, PreviewZoom } from '../sprite/previewFlow';
import { WIZARD_STEPS } from '../sprite/steps';
import type { SliceState } from '../sprite/stripFlow';
import type {
  AnchorSource,
  ApprovedAnchor,
  EditorClip,
  SpriteProjectState,
  StripOrigin,
  StripSource,
  WizardStepId,
} from '../sprite/types';
import type {
  ArenaRoleClips,
  ChosenSpriteClip,
  ChosenSpriteProject,
  HydratedSpriteProject,
  PersistedAnchorMeta,
  PersistedClipMeta,
  PersistedPreviewView,
  PersistedSpriteSettings,
  PersistedStripMeta,
} from './types';

const READY_STEPS = new Set<WizardStepId>(WIZARD_STEPS.filter((step) => step.ready).map((step) => step.id));
const VALID_BACKDROPS = new Set<PreviewBackdrop>(['checker', 'dark', 'light']);
const VALID_ZOOMS = new Set<PreviewZoom>(['fit', '1x', '2x']);
const VALID_ANCHOR_SOURCES = new Set<AnchorSource>(['sample', 'sample-project', 'upload', 'generated']);
const VALID_STRIP_ORIGINS = new Set<StripOrigin>(['sample', 'sample-project', 'upload', 'generated']);

export function imageToPngBlob(image: RgbaImage): Blob {
  return new Blob([encodePng(image)], { type: 'image/png' });
}

/**
 * Produces a real scaled PNG thumbnail (longest edge <= 256, never upscaled, alpha preserved).
 * Uses `createThumbnail` in browsers and falls back to deterministic RGBA downscale in jsdom.
 */
export async function buildProjectThumbnail(sourceImage: RgbaImage, sourcePngBlob: Blob): Promise<Blob> {
  if (typeof createImageBitmap === 'function' && typeof document !== 'undefined') {
    try {
      return await createThumbnail(sourcePngBlob, THUMBNAIL_MAX_EDGE);
    } catch {
      // Fall through to pure RGBA downscaling when a headless environment lacks full canvas toBlob support.
    }
  }
  const longest = Math.max(sourceImage.width, sourceImage.height);
  const scale = Math.min(1, THUMBNAIL_MAX_EDGE / longest);
  const width = Math.max(1, Math.round(sourceImage.width * scale));
  const height = Math.max(1, Math.round(sourceImage.height * scale));
  const scaled = width === sourceImage.width && height === sourceImage.height ? sourceImage : resizeRgba(sourceImage, width, height);
  return imageToPngBlob(scaled);
}

/** Picks the best sprite image to derive the project thumbnail from: active clip frame 0, first frame, anchor, or strip. */
export function pickThumbnailSource(state: SpriteProjectState): { assetId: string; image: RgbaImage; hash: string } | null {
  const activeClip = state.clips.find((clip) => clip.id === state.preview.activeClipId) ?? null;
  if (activeClip && activeClip.frames[0] && activeClip.frameAssetIds[0]) {
    return { assetId: activeClip.frameAssetIds[0], image: activeClip.frames[0], hash: activeClip.frameHashes[0] ?? '' };
  }
  const firstWithFrames = state.clips.find((clip) => clip.frames.length > 0 && clip.frameAssetIds[0]);
  if (firstWithFrames && firstWithFrames.frames[0] && firstWithFrames.frameAssetIds[0]) {
    return {
      assetId: firstWithFrames.frameAssetIds[0],
      image: firstWithFrames.frames[0],
      hash: firstWithFrames.frameHashes[0] ?? '',
    };
  }
  if (state.anchor) {
    return { assetId: state.anchor.assetId, image: state.anchor.image, hash: state.anchor.hash };
  }
  if (state.strips[0]) {
    return { assetId: state.strips[0].assetId, image: state.strips[0].image, hash: state.strips[0].hash };
  }
  return null;
}

export function canSaveProjectState(state: SpriteProjectState): boolean {
  return pickThumbnailSource(state) !== null;
}

function asBoxes(value: unknown): Box[] | null {
  if (!Array.isArray(value)) return null;
  const out: Box[] = [];
  for (const item of value) {
    if (
      item === null ||
      typeof item !== 'object' ||
      !Number.isInteger((item as Box).x) ||
      !Number.isInteger((item as Box).y) ||
      !Number.isInteger((item as Box).w) ||
      !Number.isInteger((item as Box).h)
    ) {
      return null;
    }
    const box = item as Box;
    out.push({ x: box.x, y: box.y, w: box.w, h: box.h });
  }
  return out;
}

function boxesToJson(boxes: readonly Box[]): JsonValue {
  return boxes.map((box) => ({ x: box.x, y: box.y, w: box.w, h: box.h }));
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function asNumberArray(value: unknown): number[] | null {
  if (!Array.isArray(value) || !value.every((entry) => typeof entry === 'number' && Number.isFinite(entry))) return null;
  return [...value];
}

function reusableBlob(existing: AssetRecord | undefined, image: RgbaImage, hash: string): Blob | null {
  if (!existing) return null;
  if (existing.meta.w === image.width && existing.meta.h === image.height && existing.meta.rgbaHash === hash) {
    return existing.blob;
  }
  return null;
}

export interface EncodedSpriteProject {
  project: SpriteProject;
  assets: AssetInput[];
}

/** Converts live Sprite Generator state into a store `SpriteProject` and PNG `AssetInput[]` ready for `saveProject`. */
export async function encodeSpriteProject(
  state: SpriteProjectState,
  slices: Record<string, SliceState>,
  previewView: PersistedPreviewView,
  editorTarget: EditorTarget | null,
  existingAssets: Map<string, AssetRecord> = new Map(),
): Promise<EncodedSpriteProject> {
  const trimmedName = state.name.trim();
  if (trimmedName === '') throw new Error('Give the project a name before saving.');

  const thumbSource = pickThumbnailSource(state);
  if (!thumbSource) throw new Error('Approve an anchor or load a sample before saving.');

  const assets: AssetInput[] = [];
  const blobsById = new Map<string, Blob>();

  const pushAsset = (id: string, kind: AssetInput['kind'], image: RgbaImage, hash: string, extraMeta: Record<string, JsonValue> = {}) => {
    const existing = existingAssets.get(id);
    const reused = reusableBlob(existing, image, hash);
    const blob = reused ?? imageToPngBlob(image);
    blobsById.set(id, blob);
    // Only send to IndexedDB when new or changed; unchanged blobs already exist in the store for this project.
    if (!reused) {
      assets.push({
        id,
        kind,
        blob,
        meta: { w: image.width, h: image.height, rgbaHash: hash, ...extraMeta },
      });
    }
  };

  if (state.anchor) {
    pushAsset(state.anchor.assetId, 'anchor', state.anchor.image, state.anchor.hash, {
      source: state.anchor.source,
      label: state.anchor.label,
      sampleId: state.anchor.sampleId ?? null,
      fileName: state.anchor.fileName ?? null,
      prompt: state.anchor.prompt ?? null,
      approvedAt: state.anchor.approvedAt,
    });
  }

  for (const strip of state.strips) {
    pushAsset(strip.assetId, 'strip', strip.image, strip.hash, {
      origin: strip.origin,
      label: strip.label,
      sampleId: strip.sampleId ?? null,
      fileName: strip.fileName ?? null,
      prompt: strip.prompt ?? null,
      requestedCount: strip.requestedCount,
    });
  }

  for (const clip of state.clips) {
    for (let i = 0; i < clip.frames.length; i += 1) {
      const frame = clip.frames[i]!;
      const frameId = clip.frameAssetIds[i];
      if (!frameId) throw new Error(`Clip "${clip.name}" frame ${i + 1} is missing an asset id.`);
      const hash = clip.frameHashes[i] ?? (await rgbaHash(frame));
      pushAsset(frameId, 'frame', frame, hash, { clipId: clip.id, frameIndex: i });
    }
  }

  const thumbSourceBlob = blobsById.get(thumbSource.assetId) ?? imageToPngBlob(thumbSource.image);
  const thumbnail = await buildProjectThumbnail(thumbSource.image, thumbSourceBlob);

  const activeClip = state.clips.find((clip) => clip.id === state.preview.activeClipId) ?? state.clips[0] ?? null;
  const preview = activeClip
    ? { fps: activeClip.fps, loop: activeClip.loop, activeClipId: activeClip.id }
    : { fps: state.preview.fps, loop: state.preview.loop, activeClipId: null };

  const stripsMeta: JsonValue[] = state.strips.map((strip) => {
    const slice = slices[strip.assetId];
    return {
      assetId: strip.assetId,
      origin: strip.origin,
      label: strip.label,
      sampleId: strip.sampleId ?? null,
      fileName: strip.fileName ?? null,
      prompt: strip.prompt ?? null,
      requestedCount: strip.requestedCount,
      createdAt: strip.createdAt,
      autoBoxes: slice?.result ? boxesToJson(slice.result.boxes) : null,
      manualBoxes: slice?.manualBoxes ? boxesToJson(slice.manualBoxes) : null,
      rows: slice?.result?.rows ?? null,
      specksDropped: slice?.result?.specksDropped ?? null,
      partsMerged: slice?.result?.partsMerged ?? null,
      strays: slice?.result?.strays ?? null,
      joinDistance: slice?.result?.joinDistance ?? null,
      speckArea: slice?.result?.speckArea ?? null,
    };
  });

  const clipMeta: Record<string, JsonValue> = {};
  for (const clip of state.clips) {
    clipMeta[clip.id] = {
      scale: clip.scale ?? null,
      referenceHeight: clip.referenceHeight ?? null,
      footYs: clip.footYs ? [...clip.footYs] : null,
      outputHeights: clip.outputHeights ? [...clip.outputHeights] : null,
      baselineY: clip.baselineY ?? null,
    };
  }

  const settings: Record<string, JsonValue> = {
    origin: state.origin,
    step: state.step,
    anchorApprovals: state.anchorApprovals,
    activeStripId: state.activeStripId,
    anchorMeta: state.anchor
      ? {
          source: state.anchor.source,
          label: state.anchor.label,
          sampleId: state.anchor.sampleId ?? null,
          fileName: state.anchor.fileName ?? null,
          prompt: state.anchor.prompt ?? null,
          approvedAt: state.anchor.approvedAt,
        }
      : null,
    stripsMeta,
    clipMeta,
    previewView: {
      background: previewView.background,
      zoom: previewView.zoom,
      showGuides: previewView.showGuides,
      frameIndex: previewView.frameIndex ?? 0,
    },
    editorTarget: editorTarget
      ? editorTarget.kind === 'clip'
        ? { kind: 'clip', clipId: editorTarget.clipId, stripAssetId: editorTarget.stripAssetId }
        : { kind: 'strip', stripAssetId: editorTarget.stripAssetId }
      : null,
  };

  const now = Date.now();
  const project: SpriteProject = {
    id: state.projectId,
    name: trimmedName,
    kind: 'sprite',
    createdAt: state.createdAt ?? now,
    updatedAt: now,
    settings,
    thumbnail,
    anchorAssetId: state.anchor?.assetId ?? null,
    stripAssetIds: state.strips.map((strip) => strip.assetId),
    clips: state.clips.map((clip) => ({
      id: clip.id,
      name: clip.name,
      stripAssetId: clip.stripAssetId,
      requestedCount: clip.requestedCount,
      boxes: cloneBoxes(clip.boxes),
      manualBoxes: clip.manualBoxes ? cloneBoxes(clip.manualBoxes) : null,
      frameAssetIds: [...clip.frameAssetIds],
      fps: clip.fps,
      loop: clip.loop,
    })),
    alignment: structuredClone(state.alignment),
    preview,
  };

  return { project, assets };
}

function parseSettings(raw: Record<string, JsonValue>): PersistedSpriteSettings {
  const out: PersistedSpriteSettings = {};
  if (raw.origin === 'new' || raw.origin === 'sample-project') out.origin = raw.origin;
  if (typeof raw.step === 'string' && READY_STEPS.has(raw.step as WizardStepId)) out.step = raw.step as WizardStepId;
  if (typeof raw.anchorApprovals === 'number' && Number.isInteger(raw.anchorApprovals) && raw.anchorApprovals >= 0) {
    out.anchorApprovals = raw.anchorApprovals;
  }
  if (raw.activeStripId === null || typeof raw.activeStripId === 'string') out.activeStripId = raw.activeStripId;

  const anchorRaw = asRecord(raw.anchorMeta);
  if (anchorRaw) {
    out.anchorMeta = {
      source: VALID_ANCHOR_SOURCES.has(anchorRaw.source as AnchorSource) ? (anchorRaw.source as AnchorSource) : 'upload',
      label: typeof anchorRaw.label === 'string' ? anchorRaw.label : 'Saved anchor',
      sampleId: typeof anchorRaw.sampleId === 'string' ? anchorRaw.sampleId : null,
      fileName: typeof anchorRaw.fileName === 'string' ? anchorRaw.fileName : null,
      prompt: typeof anchorRaw.prompt === 'string' ? anchorRaw.prompt : null,
      approvedAt: typeof anchorRaw.approvedAt === 'number' ? anchorRaw.approvedAt : Date.now(),
    };
  }

  if (Array.isArray(raw.stripsMeta)) {
    const parsed: PersistedStripMeta[] = [];
    for (const entry of raw.stripsMeta) {
      const rec = asRecord(entry);
      if (!rec || typeof rec.assetId !== 'string') continue;
      parsed.push({
        assetId: rec.assetId,
        origin: VALID_STRIP_ORIGINS.has(rec.origin as StripOrigin) ? (rec.origin as StripOrigin) : 'upload',
        label: typeof rec.label === 'string' ? rec.label : 'Saved strip',
        sampleId: typeof rec.sampleId === 'string' ? rec.sampleId : null,
        fileName: typeof rec.fileName === 'string' ? rec.fileName : null,
        prompt: typeof rec.prompt === 'string' ? rec.prompt : null,
        requestedCount:
          typeof rec.requestedCount === 'number' && Number.isInteger(rec.requestedCount) && rec.requestedCount >= 1
            ? rec.requestedCount
            : 4,
        createdAt: typeof rec.createdAt === 'number' ? rec.createdAt : Date.now(),
        autoBoxes: asBoxes(rec.autoBoxes),
        manualBoxes: asBoxes(rec.manualBoxes),
        rows: typeof rec.rows === 'number' ? rec.rows : null,
        specksDropped: typeof rec.specksDropped === 'number' ? rec.specksDropped : null,
        partsMerged: typeof rec.partsMerged === 'number' ? rec.partsMerged : null,
        strays: typeof rec.strays === 'number' ? rec.strays : null,
        joinDistance: typeof rec.joinDistance === 'number' ? rec.joinDistance : null,
        speckArea: typeof rec.speckArea === 'number' ? rec.speckArea : null,
      });
    }
    out.stripsMeta = parsed;
  }

  const clipMetaRaw = asRecord(raw.clipMeta);
  if (clipMetaRaw) {
    const parsedClips: Record<string, PersistedClipMeta> = {};
    for (const [clipId, value] of Object.entries(clipMetaRaw)) {
      const rec = asRecord(value);
      if (!rec) continue;
      parsedClips[clipId] = {
        scale: typeof rec.scale === 'number' && Number.isFinite(rec.scale) ? rec.scale : null,
        referenceHeight: typeof rec.referenceHeight === 'number' && Number.isFinite(rec.referenceHeight) ? rec.referenceHeight : null,
        footYs: asNumberArray(rec.footYs),
        outputHeights: asNumberArray(rec.outputHeights),
        baselineY: typeof rec.baselineY === 'number' && Number.isFinite(rec.baselineY) ? rec.baselineY : null,
      };
    }
    out.clipMeta = parsedClips;
  }

  const previewRaw = asRecord(raw.previewView);
  if (previewRaw) {
    out.previewView = {
      background: VALID_BACKDROPS.has(previewRaw.background as PreviewBackdrop)
        ? (previewRaw.background as PreviewBackdrop)
        : 'checker',
      zoom: VALID_ZOOMS.has(previewRaw.zoom as PreviewZoom) ? (previewRaw.zoom as PreviewZoom) : 'fit',
      showGuides: typeof previewRaw.showGuides === 'boolean' ? previewRaw.showGuides : false,
      frameIndex:
        typeof previewRaw.frameIndex === 'number' && Number.isInteger(previewRaw.frameIndex) && previewRaw.frameIndex >= 0
          ? previewRaw.frameIndex
          : 0,
    };
  }

  const targetRaw = asRecord(raw.editorTarget);
  if (targetRaw && typeof targetRaw.stripAssetId === 'string') {
    if (targetRaw.kind === 'clip' && typeof targetRaw.clipId === 'string') {
      out.editorTarget = { kind: 'clip', clipId: targetRaw.clipId, stripAssetId: targetRaw.stripAssetId };
    } else if (targetRaw.kind === 'strip') {
      out.editorTarget = { kind: 'strip', stripAssetId: targetRaw.stripAssetId };
    }
  }

  return out;
}

async function decodeAssetRecord(client: WorkerClient, record: AssetRecord): Promise<{ image: RgbaImage; hash: string }> {
  const bytes = new Uint8Array(await record.blob.arrayBuffer());
  return client.call('decode', { bytes }, [bytes.buffer]);
}

/**
 * Decodes a `LoadedProject` from IndexedDB into full editor state (`ApprovedAnchor`, `StripSource[]`,
 * `EditorClip[]`, and strip `SliceState` with exact preserved manual boxes) via the pipeline worker.
 */
export async function decodeLoadedProject(
  loaded: LoadedProject,
  options: { client?: WorkerClient } = {},
): Promise<HydratedSpriteProject> {
  const client = options.client ?? pipelineClient();
  const { project, assets, missingAssetIds } = loaded;
  const settings = parseSettings(project.settings);

  // 1. Decode anchor
  let anchor: ApprovedAnchor | null = null;
  if (project.anchorAssetId) {
    const record = assets.get(project.anchorAssetId);
    if (record) {
      const { image, hash } = await decodeAssetRecord(client, record);
      const census = await client.call('alphaStats', { image });
      const meta: PersistedAnchorMeta = settings.anchorMeta ?? {
        source: VALID_ANCHOR_SOURCES.has(record.meta.source as AnchorSource) ? (record.meta.source as AnchorSource) : 'upload',
        label: typeof record.meta.label === 'string' ? record.meta.label : project.name,
        sampleId: typeof record.meta.sampleId === 'string' ? record.meta.sampleId : null,
        fileName: typeof record.meta.fileName === 'string' ? record.meta.fileName : null,
        prompt: typeof record.meta.prompt === 'string' ? record.meta.prompt : null,
        approvedAt: typeof record.meta.approvedAt === 'number' ? record.meta.approvedAt : project.createdAt,
      };
      anchor = {
        assetId: project.anchorAssetId,
        source: meta.source,
        label: meta.label,
        sampleId: meta.sampleId ?? undefined,
        fileName: meta.fileName ?? undefined,
        prompt: meta.prompt ?? undefined,
        image,
        hash,
        stats: {
          transparent: census.transparent,
          partial: census.partial,
          opaque: census.opaque,
          content: census.content,
          bounds: census.bounds,
          touchesEdge: touchesEdge(census.bounds, image),
        },
        createdAt: record.createdAt,
        approvedAt: meta.approvedAt,
      };
    }
  }

  // 2. Collect and decode strips in stable order
  const stripMetaById = new Map((settings.stripsMeta ?? []).map((entry) => [entry.assetId, entry]));
  const orderedStripIds: string[] = [];
  const pushStripId = (id: string | null | undefined) => {
    if (id && !orderedStripIds.includes(id)) orderedStripIds.push(id);
  };
  for (const id of project.stripAssetIds ?? []) pushStripId(id);
  for (const meta of settings.stripsMeta ?? []) pushStripId(meta.assetId);
  for (const clip of project.clips) pushStripId(clip.stripAssetId);
  for (const record of assets.values()) {
    if (record.kind === 'strip') pushStripId(record.id);
  }

  const strips: StripSource[] = [];
  for (const stripId of orderedStripIds) {
    const record = assets.get(stripId);
    if (!record) continue;
    const { image, hash } = await decodeAssetRecord(client, record);
    const savedMeta = stripMetaById.get(stripId);
    const matchingClip = project.clips.find((clip) => clip.stripAssetId === stripId);
    const origin: StripOrigin =
      savedMeta?.origin ??
      (VALID_STRIP_ORIGINS.has(record.meta.origin as StripOrigin) ? (record.meta.origin as StripOrigin) : 'upload');
    const requestedCount =
      savedMeta?.requestedCount ??
      (typeof record.meta.requestedCount === 'number' && Number.isInteger(record.meta.requestedCount) && record.meta.requestedCount >= 1
        ? record.meta.requestedCount
        : (matchingClip?.requestedCount ?? 4));
    strips.push({
      assetId: stripId,
      sampleId: savedMeta?.sampleId ?? (typeof record.meta.sampleId === 'string' ? record.meta.sampleId : undefined),
      image,
      hash,
      origin,
      label: savedMeta?.label ?? (typeof record.meta.label === 'string' ? record.meta.label : (matchingClip?.name ?? 'Saved strip')),
      fileName: savedMeta?.fileName ?? (typeof record.meta.fileName === 'string' ? record.meta.fileName : undefined),
      prompt: savedMeta?.prompt ?? (typeof record.meta.prompt === 'string' ? record.meta.prompt : undefined),
      requestedCount,
      createdAt: savedMeta?.createdAt ?? record.createdAt,
    });
  }

  // 3. Decode clips and aligned frame PNGs in exact order
  const defaultBaselineY = project.alignment.cell ? project.alignment.cell.h - 1 - project.alignment.baselineOffset : undefined;
  const clips: EditorClip[] = [];
  for (const clip of project.clips) {
    const frames: RgbaImage[] = [];
    const frameHashes: string[] = [];
    const validFrameAssetIds: string[] = [];
    for (const frameAssetId of clip.frameAssetIds) {
      const record = assets.get(frameAssetId);
      if (!record) continue;
      const decoded = await decodeAssetRecord(client, record);
      frames.push(decoded.image);
      frameHashes.push(decoded.hash);
      validFrameAssetIds.push(frameAssetId);
    }
    const meta = settings.clipMeta?.[clip.id];
    clips.push({
      id: clip.id,
      name: clip.name,
      stripAssetId: clip.stripAssetId,
      requestedCount: clip.requestedCount,
      boxes: cloneBoxes(clip.boxes),
      manualBoxes: clip.manualBoxes ? cloneBoxes(clip.manualBoxes) : null,
      frameAssetIds: validFrameAssetIds,
      fps: clip.fps,
      loop: clip.loop,
      frames,
      frameHashes,
      scale: meta?.scale ?? undefined,
      referenceHeight: meta?.referenceHeight ?? undefined,
      footYs: meta?.footYs ?? undefined,
      outputHeights: meta?.outputHeights ?? undefined,
      baselineY: meta?.baselineY ?? defaultBaselineY,
    });
  }

  // 4. Hydrate per-strip slice states (preserving manualBoxes verbatim so SliceAlignStep never re-slices over them)
  const slices: Record<string, SliceState> = {};
  for (const strip of strips) {
    const savedMeta = stripMetaById.get(strip.assetId);
    const matchingClip = clips.find((clip) => clip.stripAssetId === strip.assetId);
    const autoBoxes = savedMeta?.autoBoxes ?? (matchingClip ? cloneBoxes(matchingClip.boxes) : null);
    const manualBoxes =
      savedMeta && savedMeta.manualBoxes !== undefined
        ? savedMeta.manualBoxes
          ? cloneBoxes(savedMeta.manualBoxes)
          : null
        : matchingClip?.manualBoxes
          ? cloneBoxes(matchingClip.manualBoxes)
          : null;

    if (autoBoxes !== null || manualBoxes !== null) {
      const safeAuto = autoBoxes ? cloneBoxes(autoBoxes) : [];
      const [alpha, autoFrames, manualFrames] = await Promise.all([
        client.call('alphaStats', { image: strip.image }),
        safeAuto.length > 0 ? client.call('extractFrames', { image: strip.image, boxes: safeAuto }) : Promise.resolve([]),
        manualBoxes && manualBoxes.length > 0
          ? client.call('extractFrames', { image: strip.image, boxes: manualBoxes })
          : Promise.resolve(null),
      ]);
      const autoFrameHashes = await Promise.all(autoFrames.map(rgbaHash));
      const frames = manualFrames ?? autoFrames;
      const frameHashes = manualFrames ? await Promise.all(manualFrames.map(rgbaHash)) : autoFrameHashes;
      slices[strip.assetId] = {
        state: 'ready',
        result: {
          boxes: safeAuto,
          requested: strip.requestedCount,
          found: safeAuto.length,
          ...describeResult(strip.requestedCount, safeAuto.length),
          rows: savedMeta?.rows ?? (safeAuto.length > 0 ? 1 : 0),
          specksDropped: savedMeta?.specksDropped ?? 0,
          partsMerged: savedMeta?.partsMerged ?? 0,
          strays: savedMeta?.strays ?? 0,
          joinDistance: savedMeta?.joinDistance ?? 0,
          speckArea: savedMeta?.speckArea ?? 0,
        },
        autoFrames,
        autoFrameHashes,
        manualBoxes,
        frames,
        frameHashes,
        alpha,
        error: null,
      };
    }
  }

  // 5. Resolve active strip, active clip, step, preview view, editor target
  const activeStripId =
    settings.activeStripId && strips.some((strip) => strip.assetId === settings.activeStripId)
      ? settings.activeStripId
      : (strips[0]?.assetId ?? null);

  const activeClip =
    (project.preview.activeClipId ? clips.find((clip) => clip.id === project.preview.activeClipId) : null) ??
    clips[0] ??
    null;

  const preview = activeClip
    ? { activeClipId: activeClip.id, fps: activeClip.fps, loop: activeClip.loop }
    : { activeClipId: null, fps: project.preview.fps, loop: project.preview.loop };

  const defaultStep: WizardStepId = clips.some((clip) => clip.frames.length > 0) ? 'preview' : 'anchor';
  const step = settings.step ?? defaultStep;

  let editorTarget: EditorTarget | null = null;
  if (settings.editorTarget) {
    const stripExists = strips.some((strip) => strip.assetId === settings.editorTarget!.stripAssetId);
    if (stripExists) {
      if (settings.editorTarget.kind === 'clip') {
        const { clipId } = settings.editorTarget;
        if (clips.some((clip) => clip.id === clipId)) editorTarget = settings.editorTarget;
      } else {
        editorTarget = settings.editorTarget;
      }
    }
  }

  const previewView: PersistedPreviewView = settings.previewView ?? {
    background: 'checker',
    zoom: 'fit',
    showGuides: false,
  };

  return {
    state: {
      projectId: project.id,
      name: project.name,
      origin: settings.origin ?? 'new',
      createdAt: project.createdAt,
      updatedAt: project.updatedAt,
      step,
      anchor,
      anchorApprovals: settings.anchorApprovals ?? (anchor ? 1 : 0),
      strips,
      activeStripId,
      clips,
      alignment: structuredClone(project.alignment),
      preview,
    },
    slices,
    editorTarget,
    previewView,
    missingAssetIds: [...missingAssetIds],
  };
}

/** Converts the memoized `SampleSpriteProject` into the shared `ChosenSpriteProject` view without mutating it. */
export function toChosenFromSample(sample: SampleSpriteProject): ChosenSpriteProject {
  return {
    source: 'sample',
    id: sample.id,
    name: sample.name,
    anchor: {
      assetId: sample.anchor.assetId,
      image: sample.anchor.image,
      hash: sample.anchor.hash,
      sampleId: sample.anchor.sampleId,
      label: sample.anchor.sampleId,
    },
    strips: sample.strips.map((strip) => ({
      assetId: strip.assetId,
      image: strip.image,
      hash: strip.hash,
      sampleId: strip.sampleId,
      label: strip.sampleId,
      requestedCount: sample.clips.find((clip) => clip.stripAssetId === strip.assetId)?.requestedCount ?? 4,
    })),
    clips: sample.clips.map((clip) => ({
      id: clip.id,
      name: clip.name,
      stripAssetId: clip.stripAssetId,
      requestedCount: clip.requestedCount,
      boxes: cloneBoxes(clip.boxes),
      manualBoxes: clip.manualBoxes ? cloneBoxes(clip.manualBoxes) : null,
      frameAssetIds: [...clip.frameAssetIds],
      frames: [...clip.frames],
      frameHashes: [...clip.frameHashes],
      fps: clip.fps,
      loop: clip.loop,
      scale: clip.scale,
      referenceHeight: clip.referenceHeight,
    })),
    alignment: structuredClone(sample.alignment),
    preview: { ...sample.preview },
    missingAssetIds: [],
  };
}

/** Converts a decoded saved project into the shared `ChosenSpriteProject` view for Relight, Arena, Pixel, and Exports. */
export function toChosenFromLoaded(hydrated: HydratedSpriteProject): ChosenSpriteProject {
  const { state, missingAssetIds } = hydrated;
  return {
    source: 'saved',
    id: state.projectId,
    name: state.name,
    anchor: state.anchor
      ? {
          assetId: state.anchor.assetId,
          image: state.anchor.image,
          hash: state.anchor.hash,
          sampleId: state.anchor.sampleId,
          label: state.anchor.label,
        }
      : null,
    strips: state.strips.map((strip) => ({
      assetId: strip.assetId,
      image: strip.image,
      hash: strip.hash,
      sampleId: strip.sampleId,
      label: strip.label,
      requestedCount: strip.requestedCount,
    })),
    clips: state.clips.map((clip) => ({
      id: clip.id,
      name: clip.name,
      stripAssetId: clip.stripAssetId,
      requestedCount: clip.requestedCount,
      boxes: cloneBoxes(clip.boxes),
      manualBoxes: clip.manualBoxes ? cloneBoxes(clip.manualBoxes) : null,
      frameAssetIds: [...clip.frameAssetIds],
      frames: [...clip.frames],
      frameHashes: [...clip.frameHashes],
      fps: clip.fps,
      loop: clip.loop,
      scale: clip.scale,
      referenceHeight: clip.referenceHeight,
    })),
    alignment: structuredClone(state.alignment),
    preview: { ...state.preview },
    missingAssetIds: [...missingAssetIds],
  };
}

/**
 * Shared Arena role mapping (architecture.md §14):
 * - `run` -> clip named `run`, else `walk`, else first clip
 * - `idle` -> clip named `idle`, else first clip
 * - `jump` -> clip named `jump`, else a 1-frame clip derived from the first frame of the run clip
 */
export function resolveArenaClips(project: Pick<ChosenSpriteProject, 'clips'>): ArenaRoleClips {
  const playable = project.clips.filter((clip) => clip.frames.length > 0);
  if (playable.length === 0) return { run: null, idle: null, jump: null };

  const byName = (target: string) =>
    playable.find((clip) => clip.name === target) ??
    playable.find((clip) => clip.name.toLowerCase() === target) ??
    null;

  const run = byName('run') ?? byName('walk') ?? playable[0] ?? null;
  const idle = byName('idle') ?? playable[0] ?? null;
  let jump: ChosenSpriteClip | null = byName('jump');
  if (!jump && run && run.frames[0]) {
    jump = {
      ...run,
      id: `${run.id}-jump-fallback`,
      name: 'jump',
      requestedCount: 1,
      boxes: run.boxes[0] ? [{ ...run.boxes[0] }] : [],
      manualBoxes: run.manualBoxes?.[0] ? [{ ...run.manualBoxes[0] }] : null,
      frameAssetIds: run.frameAssetIds[0] ? [run.frameAssetIds[0]] : [],
      frames: [cloneImage(run.frames[0])],
      frameHashes: run.frameHashes[0] ? [run.frameHashes[0]] : [],
      loop: false,
    };
  }
  return { run, idle, jump };
}
