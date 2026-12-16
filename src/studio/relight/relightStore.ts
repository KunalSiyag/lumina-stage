import { create } from 'zustand';
import type { ChosenSpriteProject } from '../library/types';
import { lightingForRig, movePreviewLight, RIG_IDS, type CinemaRigId, type PreviewLight, type PreviewLighting, type Vec3 } from './rig';
import type { GenerationFailure } from '../sprite/failure';
import type { NormalOrigin, NormalSource } from './normalMaps';
import type { NormalRequestSummary } from './normalGeneration';

export interface RelightSpriteMeta {
  key: string;
  label: string;
  kind: 'anchor' | 'strip';
  sampleId: string | null;
  width: number;
  height: number;
}

export interface NormalGenerationTarget {
  projectId: string;
  spriteKey: string;
  label: string;
  kind: 'anchor' | 'strip';
}

export type NormalGenerationStatus = 'idle' | 'running' | 'succeeded' | 'failed' | 'discarded';

export interface NormalGenerationState {
  status: NormalGenerationStatus;
  /** Presses of Generate that started a request. */
  attempts: number;
  target: NormalGenerationTarget | null;
  request: NormalRequestSummary | null;
  failure: GenerationFailure | null;
  /** What happened to a returned map: applied, or why it was not. */
  notice: string | null;
  /** The decoded map Google returned, before resampling and conversion. */
  result: { width: number; height: number; hash: string } | null;
}

export interface RawNormalInfo {
  width: number;
  height: number;
  /** True when the painted map was resampled to the sprite's size before conversion. */
  resampled: boolean;
}

export function idleNormalGeneration(): NormalGenerationState {
  return { status: 'idle', attempts: 0, target: null, request: null, failure: null, notice: null, result: null };
}

export interface RelightPointer {
  clientX: number;
  clientY: number;
  world: Vec3;
}

interface RelightState extends PreviewLighting {
  project: { source: 'sample' | 'saved'; id: string; name: string } | null;
  sprite: RelightSpriteMeta | null;
  selectedLightIndex: number;
  normalSource: NormalSource;
  normalStatus: 'idle' | 'loading' | 'ready' | 'error';
  normalHash: string | null;
  normalError: string | null;
  /** Painted source only: where the displayed map came from and its size before conversion. */
  normalOrigin: NormalOrigin | null;
  normalRaw: RawNormalInfo | null;
  flipGreen: boolean;
  dragging: boolean;
  pointer: RelightPointer | null;
  generation: NormalGenerationState;
  setProject: (project: ChosenSpriteProject, sprite: RelightSpriteMeta) => void;
  setSprite: (sprite: RelightSpriteMeta) => void;
  applyPreset: (id: CinemaRigId) => void;
  selectLight: (index: number) => void;
  dragLight: (index: number, position: Vec3, pointer: RelightPointer) => void;
  endDrag: () => void;
  setNormalSource: (source: NormalSource) => void;
  setFlipGreen: (flipGreen: boolean) => void;
  setNormalState: (
    state: Pick<RelightState, 'normalStatus' | 'normalHash' | 'normalError'> &
      Partial<Pick<RelightState, 'normalOrigin' | 'normalRaw'>>,
  ) => void;
  setGeneration: (patch: Partial<NormalGenerationState>) => void;
  /** Clears a finished attempt's message; a running request is left alone. */
  dismissGeneration: () => void;
}

const NORMAL_IDLE = {
  normalStatus: 'idle',
  normalHash: null,
  normalError: null,
  normalOrigin: null,
  normalRaw: null,
} as const;

export function spriteOptions(project: ChosenSpriteProject): Array<RelightSpriteMeta & { image: ChosenSpriteProject['strips'][number]['image'] }> {
  const options: Array<RelightSpriteMeta & { image: ChosenSpriteProject['strips'][number]['image'] }> = [];
  if (project.anchor) {
    options.push({
      key: project.anchor.assetId,
      label: `${project.anchor.label} · anchor`,
      kind: 'anchor',
      sampleId: project.anchor.sampleId ?? null,
      width: project.anchor.image.width,
      height: project.anchor.image.height,
      image: project.anchor.image,
    });
  }
  for (const strip of project.strips) {
    options.push({
      key: strip.assetId,
      label: `${strip.label} · strip`,
      kind: 'strip',
      sampleId: strip.sampleId ?? null,
      width: strip.image.width,
      height: strip.image.height,
      image: strip.image,
    });
  }
  return options;
}

function settledGeneration(generation: NormalGenerationState): NormalGenerationState {
  return generation.status === 'running' ? generation : { ...generation, status: 'idle', failure: null, notice: null };
}

export const useRelight = create<RelightState>((set) => ({
  ...lightingForRig('golden'),
  project: null,
  sprite: null,
  selectedLightIndex: 0,
  normalSource: 'painted',
  ...NORMAL_IDLE,
  flipGreen: false,
  dragging: false,
  pointer: null,
  generation: idleNormalGeneration(),
  setProject: (project, sprite) => set((state) => ({
    project: { source: project.source, id: project.id, name: project.name },
    sprite,
    ...NORMAL_IDLE,
    selectedLightIndex: 0,
    dragging: false,
    pointer: null,
    generation: settledGeneration(state.generation),
  })),
  setSprite: (sprite) => set((state) => ({ sprite, ...NORMAL_IDLE, generation: settledGeneration(state.generation) })),
  applyPreset: (id) => set({ ...lightingForRig(id), selectedLightIndex: 0, dragging: false }),
  selectLight: (index) => set((state) => ({ selectedLightIndex: Math.max(0, Math.min(index, state.lights.length - 1)) })),
  dragLight: (index, position, pointer) => set((state) => ({
    lights: movePreviewLight(state, index, position).lights,
    selectedLightIndex: index,
    dragging: true,
    pointer,
  })),
  endDrag: () => set({ dragging: false }),
  setNormalSource: (normalSource) => set({ normalSource, ...NORMAL_IDLE }),
  setFlipGreen: (flipGreen) => set({ flipGreen, ...NORMAL_IDLE }),
  setNormalState: (state) => set(state),
  setGeneration: (patch) => set((state) => ({ generation: { ...state.generation, ...patch } })),
  dismissGeneration: () => set((state) => ({ generation: settledGeneration(state.generation) })),
}));

export function resetRelight(): void {
  useRelight.setState({
    ...lightingForRig('golden'),
    project: null,
    sprite: null,
    selectedLightIndex: 0,
    normalSource: 'painted',
    ...NORMAL_IDLE,
    flipGreen: false,
    dragging: false,
    pointer: null,
    generation: idleNormalGeneration(),
  });
}

export function relightSnapshot() {
  const state = useRelight.getState();
  return {
    lights: state.lights.map((light: PreviewLight) => ({ ...light, position: [...light.position], posNorm: [...light.posNorm] })),
    ambient: state.ambient,
    preset: state.preset,
    presets: [...RIG_IDS],
    normalSource: state.normalSource,
    renderer: 'three.js WebGLRenderer',
    project: state.project,
    sprite: state.sprite,
    selectedLightIndex: state.selectedLightIndex,
    normalStatus: state.normalStatus,
    normalHash: state.normalHash,
    normalError: state.normalError,
    normalOrigin: state.normalOrigin,
    normalRaw: state.normalRaw ? { ...state.normalRaw } : null,
    flipGreen: state.flipGreen,
    dragging: state.dragging,
    pointer: state.pointer,
    mapping: { xyScale: 4, zBase: 2, zScale: 4 },
    generation: {
      status: state.generation.status,
      attempts: state.generation.attempts,
      target: state.generation.target ? { ...state.generation.target } : null,
      request: state.generation.request ? { ...state.generation.request } : null,
      failure: state.generation.failure ? { ...state.generation.failure } : null,
      notice: state.generation.notice,
      result: state.generation.result ? { ...state.generation.result } : null,
    },
  };
}
