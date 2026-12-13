import { create } from 'zustand';
import { buildSampleSpriteProject, type SampleSpriteProject } from './sampleProject';
import { useSamples } from './samplesStore';

export type SampleProjectStatus = 'idle' | 'building' | 'ready' | 'error';

interface SampleProjectState {
  status: SampleProjectStatus;
  error: string | null;
  project: SampleSpriteProject | null;
  /** Builds the sample project once and hands the same in-memory object to every caller. */
  ensure: () => Promise<SampleSpriteProject>;
}

let inFlight: Promise<SampleSpriteProject> | null = null;

async function buildFromSharedManifest(): Promise<SampleSpriteProject> {
  await useSamples.getState().load();
  const { manifest, error } = useSamples.getState();
  if (!manifest) throw new Error(`The sample library could not load: ${error ?? 'no manifest'}.`);
  return buildSampleSpriteProject({ manifest });
}

/**
 * The one shared sample sprite project (architecture.md §14). The Sprite Generator, Relightable Sprites,
 * Playtest Arena and the pixel pass all call `ensure()`; nothing is written to IndexedDB.
 */
export const useSampleProject = create<SampleProjectState>((set, get) => ({
  status: 'idle',
  error: null,
  project: null,
  ensure() {
    const { project } = get();
    if (project) return Promise.resolve(project);
    if (inFlight) return inFlight;
    set({ status: 'building', error: null });
    const run = buildFromSharedManifest().then(
      (built) => {
        set({ status: 'ready', error: null, project: built });
        return built;
      },
      (error: unknown) => {
        set({ status: 'error', error: error instanceof Error ? error.message : String(error) });
        throw error;
      },
    );
    inFlight = run;
    const clear = () => {
      if (inFlight === run) inFlight = null;
    };
    run.then(clear, clear);
    return run;
  },
}));

/** JSON view for `window.__studio.samples.spriteProject`: ids, sizes, hashes and settings, never pixels. */
export function spriteProjectSnapshot() {
  const { status, error, project } = useSampleProject.getState();
  return {
    status,
    error,
    storage: 'memory' as const,
    id: project?.id ?? null,
    name: project?.name ?? null,
    anchor: project
      ? {
          assetId: project.anchor.assetId,
          sampleId: project.anchor.sampleId,
          width: project.anchor.image.width,
          height: project.anchor.image.height,
          visibleHeight: project.anchor.visibleHeight,
          hash: project.anchor.hash,
        }
      : null,
    strips: (project?.strips ?? []).map((strip) => ({
      assetId: strip.assetId,
      sampleId: strip.sampleId,
      width: strip.image.width,
      height: strip.image.height,
      hash: strip.hash,
    })),
    cell: project?.alignment.cell ?? null,
    pivot: project?.alignment.pivot ?? null,
    alignment: project?.alignment ?? null,
    preview: project?.preview ?? null,
    clipCount: project?.clips.length ?? 0,
    frameCount: project?.clips.reduce((total, clip) => total + clip.frames.length, 0) ?? 0,
    clips: (project?.clips ?? []).map((clip) => ({
      id: clip.id,
      name: clip.name,
      fps: clip.fps,
      loop: clip.loop,
      requestedCount: clip.requestedCount,
      frameCount: clip.frames.length,
      stripAssetId: clip.stripAssetId,
      boxes: clip.boxes,
      scale: clip.scale,
      frameAssetIds: clip.frameAssetIds,
      frameHashes: clip.frameHashes,
    })),
  };
}
