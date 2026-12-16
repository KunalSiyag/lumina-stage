import { create } from 'zustand';
import type { RgbaImage } from '../../shared/image/rgba';
import type { DepthBandsResult, DepthMap, DepthMode } from '../../shared/pipeline/depth';
import { createPipelineClient, type WorkerClient } from '../../shared/pipeline/workers';
import { layerAmplitudes } from './motion';
import { loadStageSets, stageSetUrl, type StageSetEntry } from './stageSets';
import { loadManifest, sampleUrl, type SampleManifest } from '../samples/manifest';
import { messageOf } from '../sprite/failure';

export type ParallaxStatus = 'idle' | 'loading' | 'splitting' | 'ready' | 'error';
export type ScenesStatus = 'idle' | 'loading' | 'ready' | 'error';
export type SceneSource = 'sample' | 'stage';

/** The depth-band count choices offered by the segmented control. */
export const BAND_CHOICES: readonly number[] = [3, 4, 5, 6];
export const DEFAULT_BANDS = 4;
export const DEFAULT_FEATHER = 4;
export const MAX_FEATHER = 12;

export const MEADOW_SCENE_ID = 'scene-meadow';

export interface SceneInfo {
  id: string;
  name: string;
  source: SceneSource;
  colorUrl: string;
  depthUrl: string;
  depthMode: DepthMode;
  zMin: number;
  zMax: number;
}

export interface ParallaxLayer {
  /** 0 is the nearest band. */
  index: number;
  near: number;
  far: number;
  coverage: number;
  visible: boolean;
  /** Parallax amplitude from `motion.ts`; the offset is `layerOffset(amp, pointer)`. */
  amp: number;
  image: RgbaImage;
}

export interface ParallaxRendererInfo {
  available: boolean;
  api: 'webgl2' | null;
  version: string | null;
  vendor: string | null;
  renderer: string | null;
  running: boolean;
  canvasWidth: number | null;
  canvasHeight: number | null;
}

const IDLE_RENDERER: ParallaxRendererInfo = {
  available: false,
  api: null,
  version: null,
  vendor: null,
  renderer: null,
  running: false,
  canvasWidth: null,
  canvasHeight: null,
};

function meadowSceneFromManifest(manifest: SampleManifest): SceneInfo {
  const scene = manifest.assets.find(
    (asset) => asset.consumers.includes('parallax') && asset.kind === 'scene',
  );
  if (!scene || !scene.depth) {
    throw new TypeError('The sample manifest lists no parallax scene with a paired depth map.');
  }
  const depth = manifest.assets.find((asset) => asset.id === scene.depth);
  if (!depth || !depth.depthMode || depth.zMin === undefined || depth.zMax === undefined) {
    throw new TypeError(`The sample manifest entry "${scene.depth}" must be a depth map with depthMode, zMin and zMax.`);
  }
  if (depth.width !== scene.width || depth.height !== scene.height) {
    throw new TypeError(`The meadow colour and depth maps must share dimensions, got ${scene.width}x${scene.height} and ${depth.width}x${depth.height}.`);
  }
  return {
    id: scene.id,
    name: scene.name.replace(/\s*\(.*\)\s*$/, ''),
    source: 'sample',
    colorUrl: sampleUrl(scene.file),
    depthUrl: sampleUrl(depth.file),
    depthMode: depth.depthMode,
    zMin: depth.zMin,
    zMax: depth.zMax,
  };
}

function stageSceneFromEntry(set: StageSetEntry): SceneInfo {
  return {
    id: set.id,
    name: set.name,
    source: 'stage',
    colorUrl: stageSetUrl(set, 'color'),
    depthUrl: stageSetUrl(set, 'depth'),
    depthMode: set.depthMode,
    zMin: set.zMin,
    zMax: set.zMax,
  };
}

async function fetchBytes(url: string): Promise<Uint8Array> {
  const response = await globalThis.fetch(url);
  if (!response.ok) throw new Error(`The scene file ${url} answered HTTP ${response.status}.`);
  return new Uint8Array(await response.arrayBuffer());
}

interface ParallaxState {
  status: ParallaxStatus;
  error: string | null;
  scenesStatus: ScenesStatus;
  scenesError: string | null;
  scenes: SceneInfo[];
  sceneId: string | null;
  bands: number;
  feather: number;
  color: RgbaImage | null;
  depth: DepthMap | null;
  layers: ParallaxLayer[];
  splitMs: number | null;
  sourceWidth: number | null;
  sourceHeight: number | null;
  pointer: { x: number; y: number; inside: boolean };
  renderer: ParallaxRendererInfo;
  loadScenes: (force?: boolean) => Promise<void>;
  loadScene: (id: string) => Promise<void>;
  setBands: (bands: number) => void;
  setFeather: (feather: number) => void;
  toggleLayer: (index: number) => void;
  setPointer: (x: number, y: number, inside: boolean) => void;
  setRenderer: (info: Partial<ParallaxRendererInfo>) => void;
  reset: () => void;
}

let client: WorkerClient | null = null;
let loadSeq = 0;
let splitSeq = 0;
let scenesSeq = 0;

export function parallaxPipeline(): WorkerClient {
  client ??= createPipelineClient();
  return client;
}

function commitSplit(
  color: RgbaImage,
  depth: DepthMap,
  result: DepthBandsResult,
  splitMs: number,
): Partial<ParallaxState> {
  const bands = result.layers.map((layer) => ({ near: layer.zNear, far: layer.zFar }));
  const amps = layerAmplitudes(bands);
  return {
    status: 'ready',
    error: null,
    color,
    depth,
    layers: result.layers.map((layer, index) => ({
      index: layer.index,
      near: layer.zNear,
      far: layer.zFar,
      coverage: layer.coverage,
      visible: true,
      amp: amps[index] ?? 0,
      image: layer.image,
    })),
    splitMs,
    sourceWidth: color.width,
    sourceHeight: color.height,
    bands: result.bands,
    feather: result.feather,
  };
}

/** Re-splits the loaded scene after a band or feather change; the newest split wins. */
async function resplit(): Promise<void> {
  const { color, depth, bands, feather } = useParallax.getState();
  if (!color || !depth) return;
  const seq = ++splitSeq;
  const loadAtStart = loadSeq;
  useParallax.setState({ status: 'splitting' });
  try {
    const started = performance.now();
    const result = await parallaxPipeline().call('splitDepthBands', { color, depth, options: { bands, feather } });
    if (seq !== splitSeq || loadAtStart !== loadSeq) return;
    useParallax.setState(() => commitSplit(color, depth, result, performance.now() - started));
  } catch (error) {
    if (seq !== splitSeq || loadAtStart !== loadSeq) return;
    useParallax.setState({ status: 'error', error: `The scene could not be split: ${messageOf(error)}` });
  }
}

export const useParallax = create<ParallaxState>()((set, get) => ({
  status: 'idle',
  error: null,
  scenesStatus: 'idle',
  scenesError: null,
  scenes: [],
  sceneId: null,
  bands: DEFAULT_BANDS,
  feather: DEFAULT_FEATHER,
  color: null,
  depth: null,
  layers: [],
  splitMs: null,
  sourceWidth: null,
  sourceHeight: null,
  pointer: { x: 0, y: 0, inside: false },
  renderer: IDLE_RENDERER,

  async loadScenes(force = false) {
    const current = get();
    if (!force && (current.scenesStatus === 'loading' || current.scenesStatus === 'ready')) return;
    const seq = ++scenesSeq;
    set({ scenesStatus: 'loading', scenesError: null });
    let scenes: SceneInfo[];
    let scenesError: string | null = null;
    try {
      scenes = [meadowSceneFromManifest(await loadManifest())];
    } catch (error) {
      if (seq !== scenesSeq) return;
      set({
        scenesStatus: 'error',
        scenesError: `The sample scene could not be read: ${messageOf(error)}`,
        scenes: [],
      });
      return;
    }
    try {
      scenes = [...scenes, ...(await loadStageSets()).map(stageSceneFromEntry)];
    } catch (error) {
      // The meadow alone keeps the tool usable; the stage scenes get their own retry.
      scenesError = `The stage scenes could not be listed: ${messageOf(error)}`;
    }
    if (seq !== scenesSeq) return;
    set({ scenes, scenesStatus: 'ready', scenesError });
    if (get().sceneId === null && scenes.length > 0) void get().loadScene(scenes[0]!.id);
  },

  async loadScene(id) {
    let scene = get().scenes.find((entry) => entry.id === id);
    if (!scene) {
      await get().loadScenes();
      scene = get().scenes.find((entry) => entry.id === id);
      if (!scene) {
        set({ status: 'error', error: `There is no scene named "${id}".`, layers: [], color: null, depth: null, splitMs: null, sourceWidth: null, sourceHeight: null });
        return;
      }
    }
    const seq = ++loadSeq;
    set({
      status: 'loading',
      error: null,
      sceneId: id,
      layers: [],
      color: null,
      depth: null,
      splitMs: null,
      sourceWidth: null,
      sourceHeight: null,
    });
    try {
      const [colorBytes, depthBytes] = await Promise.all([fetchBytes(scene.colorUrl), fetchBytes(scene.depthUrl)]);
      const pipeline = parallaxPipeline();
      const [{ image: color }, { image: depthImage }] = await Promise.all([
        pipeline.call('decode', { bytes: colorBytes }, [colorBytes.buffer]),
        pipeline.call('decode', { bytes: depthBytes }, [depthBytes.buffer]),
      ]);
      if (color.width !== depthImage.width || color.height !== depthImage.height) {
        throw new Error(
          `The colour and depth maps must share dimensions, got ${color.width}x${color.height} and ${depthImage.width}x${depthImage.height}.`,
        );
      }
      const depth = await pipeline.call('decodeDepth', {
        image: depthImage,
        mode: scene.depthMode,
        zMin: scene.zMin,
        zMax: scene.zMax,
      });
      const { bands, feather } = get();
      const started = performance.now();
      const result = await pipeline.call('splitDepthBands', { color, depth, options: { bands, feather } });
      if (seq !== loadSeq) return;
      set(() => commitSplit(color, depth, result, performance.now() - started));
      // A band or feather change that landed while this load was in flight must not be lost.
      if (get().bands !== bands || get().feather !== feather) void resplit();
    } catch (error) {
      if (seq !== loadSeq) return;
      set({ status: 'error', error: `The scene "${id}" could not be loaded: ${messageOf(error)}` });
    }
  },

  setBands(bands) {
    if (!BAND_CHOICES.includes(bands) || get().bands === bands) return;
    set({ bands });
    void resplit();
  },

  setFeather(feather) {
    if (!Number.isInteger(feather) || feather < 0 || feather > MAX_FEATHER || get().feather === feather) return;
    set({ feather });
    void resplit();
  },

  toggleLayer(index) {
    const layers = get().layers;
    const layer = layers[index];
    if (!layer) return;
    set({ layers: layers.map((entry) => (entry.index === index ? { ...entry, visible: !entry.visible } : entry)) });
  },

  setPointer(x, y, inside) {
    const clamp = (value: number) => Math.min(1, Math.max(-1, value));
    set({ pointer: { x: clamp(x), y: clamp(y), inside } });
  },

  setRenderer(info) {
    set({ renderer: { ...get().renderer, ...info } });
  },

  reset() {
    scenesSeq += 1;
    loadSeq += 1;
    splitSeq += 1;
    set({
      status: 'idle',
      error: null,
      scenesStatus: 'idle',
      scenesError: null,
      scenes: [],
      sceneId: null,
      bands: DEFAULT_BANDS,
      feather: DEFAULT_FEATHER,
      color: null,
      depth: null,
      layers: [],
      splitMs: null,
      sourceWidth: null,
      sourceHeight: null,
      pointer: { x: 0, y: 0, inside: false },
      renderer: IDLE_RENDERER,
    });
  },
}));

/** Test helper: fresh state and a stopped worker between cases. */
export function resetParallax(): void {
  useParallax.getState().reset();
  client?.terminate();
  client = null;
}

/** Nonempty = the band holds source pixels, so the scene really has that many depth planes. */
export function countNonemptyLayers(layers: readonly ParallaxLayer[]): number {
  return layers.filter((layer) => layer.coverage > 0).length;
}
