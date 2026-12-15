import { create } from 'zustand';
import type { ChosenSpriteProject } from '../library/types';
import { lightingForRig, movePreviewLight, RIG_IDS, type CinemaRigId, type PreviewLight, type PreviewLighting, type Vec3 } from './rig';
import type { NormalSource } from './normalMaps';

export interface RelightSpriteMeta {
  key: string;
  label: string;
  kind: 'anchor' | 'strip';
  sampleId: string | null;
  width: number;
  height: number;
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
  flipGreen: boolean;
  dragging: boolean;
  pointer: RelightPointer | null;
  setProject: (project: ChosenSpriteProject, sprite: RelightSpriteMeta) => void;
  setSprite: (sprite: RelightSpriteMeta) => void;
  applyPreset: (id: CinemaRigId) => void;
  selectLight: (index: number) => void;
  dragLight: (index: number, position: Vec3, pointer: RelightPointer) => void;
  endDrag: () => void;
  setNormalSource: (source: NormalSource) => void;
  setFlipGreen: (flipGreen: boolean) => void;
  setNormalState: (state: Pick<RelightState, 'normalStatus' | 'normalHash' | 'normalError'>) => void;
}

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

export const useRelight = create<RelightState>((set) => ({
  ...lightingForRig('golden'),
  project: null,
  sprite: null,
  selectedLightIndex: 0,
  normalSource: 'painted',
  normalStatus: 'idle',
  normalHash: null,
  normalError: null,
  flipGreen: false,
  dragging: false,
  pointer: null,
  setProject: (project, sprite) => set({
    project: { source: project.source, id: project.id, name: project.name },
    sprite,
    normalStatus: 'idle',
    normalHash: null,
    normalError: null,
    selectedLightIndex: 0,
    dragging: false,
    pointer: null,
  }),
  setSprite: (sprite) => set({ sprite, normalStatus: 'idle', normalHash: null, normalError: null }),
  applyPreset: (id) => set({ ...lightingForRig(id), selectedLightIndex: 0, dragging: false }),
  selectLight: (index) => set((state) => ({ selectedLightIndex: Math.max(0, Math.min(index, state.lights.length - 1)) })),
  dragLight: (index, position, pointer) => set((state) => ({
    lights: movePreviewLight(state, index, position).lights,
    selectedLightIndex: index,
    dragging: true,
    pointer,
  })),
  endDrag: () => set({ dragging: false }),
  setNormalSource: (normalSource) => set({ normalSource, normalStatus: 'idle', normalHash: null, normalError: null }),
  setFlipGreen: (flipGreen) => set({ flipGreen, normalStatus: 'idle', normalHash: null, normalError: null }),
  setNormalState: (state) => set(state),
}));

export function resetRelight(): void {
  useRelight.setState({
    ...lightingForRig('golden'),
    project: null,
    sprite: null,
    selectedLightIndex: 0,
    normalSource: 'painted',
    normalStatus: 'idle',
    normalHash: null,
    normalError: null,
    flipGreen: false,
    dragging: false,
    pointer: null,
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
    flipGreen: state.flipGreen,
    dragging: state.dragging,
    pointer: state.pointer,
    mapping: { xyScale: 4, zBase: 2, zScale: 4 },
  };
}
