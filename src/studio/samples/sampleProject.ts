import { rgbaHash } from '../../shared/image/hash';
import { cloneImage, type RgbaImage } from '../../shared/image/rgba';
import { createPipelineClient, type WorkerClient } from '../../shared/pipeline/workers';
import { newAssetId, newClipId, newProjectId } from '../../shared/store/ids';
import type { AlignmentSettings, Clip, PreviewSettings } from '../../shared/store/types';
import { loadManifest, sampleUrl, type SampleAsset, type SampleManifest } from './manifest';

export const SAMPLE_PROJECT_NAME = 'Fox Mechanic sample';
export const SAMPLE_ANCHOR_ID = 'fox-anchor';
/** Manifest consumer slugs of the tools that start from the sample sprite project. */
export const SAMPLE_PROJECT_CONSUMERS = ['sprites', 'relight', 'arena', 'pixel'] as const;
/** The walk frame the jump clip holds: the one with the trailing foot raised highest. */
export const JUMP_SOURCE_FRAME = 3;

/** Clip name, the manifest strip it is cut from, and its playback rate (architecture.md §14). */
const STRIP_CLIPS = [
  { name: 'idle', sampleId: 'fox-strip-idle', fps: 8 },
  { name: 'walk', sampleId: 'fox-strip-walk', fps: 12 },
] as const;
const JUMP_CLIP = { name: 'jump', fromClip: 'walk', fps: 12 } as const;

/** A decoded sample file with the id its asset record will have once the project is saved. */
export interface SampleSource {
  assetId: string;
  sampleId: string;
  image: RgbaImage;
  /** SHA-256 of the native RGBA bytes. */
  hash: string;
}

/** A store `Clip` plus the pixels its `frameAssetIds` will point at. */
export interface SampleClip extends Clip {
  frames: RgbaImage[];
  frameHashes: string[];
  /** The strip-wide factor the aligner applied, and the clip height it mapped to the anchor height. */
  scale: number;
  referenceHeight: number;
}

/**
 * The in-memory sample sprite project. Its ids, clips, alignment and preview settings already have the
 * store's shape, so saving it later is a conversion, not a rebuild. Nothing here touches IndexedDB.
 */
export interface SampleSpriteProject {
  id: string;
  name: string;
  anchor: SampleSource & { visibleHeight: number };
  strips: SampleSource[];
  clips: SampleClip[];
  alignment: AlignmentSettings;
  preview: PreviewSettings;
}

export interface BuildSampleOptions {
  /** Defaults to the manifest fetched from `demo/manifest.json`. */
  manifest?: SampleManifest;
  /** A worker client the caller owns; it is left running. */
  client?: WorkerClient;
  /** Makes the worker client when none is given; the builder ends it afterwards. Defaults to the real pipeline worker. */
  createClient?: () => WorkerClient;
}

function sampleAsset(manifest: SampleManifest, id: string): SampleAsset {
  const asset = manifest.assets.find((candidate) => candidate.id === id);
  if (!asset) throw new Error(`The sample manifest has no "${id}" asset, so the sample sprite project cannot be built.`);
  return asset;
}

async function loadSource(client: WorkerClient, asset: SampleAsset): Promise<SampleSource> {
  const url = sampleUrl(asset.file);
  const response = await globalThis.fetch(url);
  if (!response.ok) throw new Error(`The sample file ${url} answered HTTP ${response.status}.`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const { image, hash } = await client.call('decode', { bytes }, [bytes.buffer]);
  if (image.width !== asset.width || image.height !== asset.height) {
    throw new Error(`${url} decodes to ${image.width}x${image.height}, but the manifest says ${asset.width}x${asset.height}.`);
  }
  return { assetId: newAssetId(), sampleId: asset.id, image, hash };
}

async function build(client: WorkerClient, manifest: SampleManifest): Promise<SampleSpriteProject> {
  const anchorAsset = sampleAsset(manifest, SAMPLE_ANCHOR_ID);
  const stripAssets = STRIP_CLIPS.map((clip) => sampleAsset(manifest, clip.sampleId));
  const [anchorSource, ...strips] = await Promise.all([anchorAsset, ...stripAssets].map((asset) => loadSource(client, asset)));

  const visible = await client.call('bounds', { image: anchorSource!.image });
  if (!visible) throw new Error('The sample anchor has no visible pixels, so there is no height to align the clips to.');

  const sliced = await Promise.all(
    strips.map((strip, index) => client.call('sliceFrames', { image: strip.image, options: { requested: stripAssets[index]!.frameCount } })),
  );
  sliced.forEach(({ result }, index) => {
    if (result.status !== 'match') {
      throw new Error(`The sample strip ${strips[index]!.sampleId} has ${result.found} figures, but the manifest lists ${result.requested}.`);
    }
  });

  const framesToAlign = sliced.map(({ frames }) => frames);
  const aligned = await client.call(
    'alignClips',
    { clips: framesToAlign, options: { anchorHeight: visible.h } },
    framesToAlign.flatMap((frames) => frames.map((frame) => frame.data.buffer as ArrayBuffer)),
  );

  const clips: SampleClip[] = [];
  for (const [index, spec] of STRIP_CLIPS.entries()) {
    const frames = aligned[index]!.frames.map((frame) => frame.image);
    clips.push({
      id: newClipId(),
      name: spec.name,
      stripAssetId: strips[index]!.assetId,
      requestedCount: stripAssets[index]!.frameCount,
      boxes: sliced[index]!.result.boxes,
      manualBoxes: null,
      frameAssetIds: frames.map(() => newAssetId()),
      fps: spec.fps,
      loop: true,
      frames,
      frameHashes: await Promise.all(frames.map(rgbaHash)),
      scale: aligned[index]!.scale,
      referenceHeight: aligned[index]!.referenceHeight,
    });
  }

  const source = clips.find((clip) => clip.name === JUMP_CLIP.fromClip)!;
  const jumpFrame = source.frames[JUMP_SOURCE_FRAME];
  if (!jumpFrame) throw new Error(`The ${source.name} clip has no frame ${JUMP_SOURCE_FRAME} for the jump clip to hold.`);
  clips.push({
    id: newClipId(),
    name: JUMP_CLIP.name,
    stripAssetId: source.stripAssetId,
    requestedCount: 1,
    boxes: [source.boxes[JUMP_SOURCE_FRAME]!],
    manualBoxes: null,
    frameAssetIds: [newAssetId()],
    fps: JUMP_CLIP.fps,
    loop: true,
    frames: [cloneImage(jumpFrame)],
    frameHashes: [source.frameHashes[JUMP_SOURCE_FRAME]!],
    scale: source.scale,
    referenceHeight: source.referenceHeight,
  });

  const { cell, pivot, settings } = aligned[0]!;
  const first = clips[0]!;
  return {
    id: newProjectId(),
    name: SAMPLE_PROJECT_NAME,
    anchor: { ...anchorSource!, visibleHeight: visible.h },
    strips,
    clips,
    alignment: {
      cell: { ...cell },
      pivot: { ...pivot },
      horizontal: settings.horizontal,
      scaleReference: settings.scaleReference,
      padding: settings.padding,
      baselineOffset: settings.baselineOffset,
    },
    preview: { fps: first.fps, loop: first.loop, activeClipId: first.id },
  };
}

/**
 * Decodes the sample anchor and strips, cuts the strips by alpha components and aligns the frames onto one
 * shared cell, all inside the pipeline worker. The result lives in memory only.
 */
export async function buildSampleSpriteProject(options: BuildSampleOptions = {}): Promise<SampleSpriteProject> {
  const owned = options.client === undefined;
  const client = options.client ?? (options.createClient ?? createPipelineClient)();
  try {
    return await build(client, options.manifest ?? (await loadManifest()));
  } finally {
    if (owned) client.terminate();
  }
}
