import type { AlignmentSettings, Box, PreviewSettings } from '../../shared/store/types';
import type { RgbaImage } from '../../shared/image/rgba';
import type { EditorTarget } from '../sprite/editorFlow';
import type { PreviewBackdrop, PreviewZoom } from '../sprite/previewFlow';
import type { SliceState } from '../sprite/stripFlow';
import type { AnchorSource, SpriteProjectState, StripOrigin, WizardStepId } from '../sprite/types';

export interface PersistedAnchorMeta {
  source: AnchorSource;
  label: string;
  sampleId: string | null;
  fileName: string | null;
  prompt: string | null;
  approvedAt: number;
}

export interface PersistedStripMeta {
  assetId: string;
  origin: StripOrigin;
  label: string;
  sampleId: string | null;
  fileName: string | null;
  prompt: string | null;
  requestedCount: number;
  createdAt: number;
  autoBoxes: Box[] | null;
  manualBoxes: Box[] | null;
  rows: number | null;
  specksDropped: number | null;
  partsMerged: number | null;
  strays: number | null;
  joinDistance: number | null;
  speckArea: number | null;
}

export interface PersistedClipMeta {
  scale: number | null;
  referenceHeight: number | null;
  footYs: number[] | null;
  outputHeights: number[] | null;
  baselineY: number | null;
}

export interface PersistedPreviewView {
  background: PreviewBackdrop;
  zoom: PreviewZoom;
  showGuides: boolean;
  frameIndex?: number;
}

export interface PersistedSpriteSettings {
  origin?: 'new' | 'sample-project';
  step?: WizardStepId;
  anchorApprovals?: number;
  activeStripId?: string | null;
  anchorMeta?: PersistedAnchorMeta | null;
  stripsMeta?: PersistedStripMeta[];
  clipMeta?: Record<string, PersistedClipMeta>;
  previewView?: PersistedPreviewView;
  editorTarget?: EditorTarget | null;
}

export interface HydratedSpriteProject {
  state: Omit<SpriteProjectState, 'saved' | 'persisted' | 'candidate'>;
  slices: Record<string, SliceState>;
  editorTarget: EditorTarget | null;
  previewView: PersistedPreviewView;
  missingAssetIds: string[];
}

export type ProjectSourceKind = 'sample' | 'saved';

export interface ChosenSpriteClip {
  id: string;
  name: string;
  stripAssetId: string | null;
  requestedCount: number;
  boxes: Box[];
  manualBoxes: Box[] | null;
  frameAssetIds: string[];
  frames: RgbaImage[];
  frameHashes: string[];
  fps: number;
  loop: boolean;
  scale?: number;
  referenceHeight?: number;
}

/** Uniform sprite project payload shared by Sprite Generator, Relight, Arena, Pixel Pass, and Exports. */
export interface ChosenSpriteProject {
  source: ProjectSourceKind;
  id: string;
  name: string;
  anchor: {
    assetId: string;
    image: RgbaImage;
    hash: string;
    sampleId?: string;
    label: string;
  } | null;
  strips: Array<{
    assetId: string;
    image: RgbaImage;
    hash: string;
    sampleId?: string;
    label: string;
    requestedCount: number;
  }>;
  clips: ChosenSpriteClip[];
  alignment: AlignmentSettings;
  preview: PreviewSettings;
  missingAssetIds: string[];
}

/** Arena clip role mapping per architecture.md §14. */
export interface ArenaRoleClips {
  run: ChosenSpriteClip | null;
  idle: ChosenSpriteClip | null;
  jump: ChosenSpriteClip | null;
}
