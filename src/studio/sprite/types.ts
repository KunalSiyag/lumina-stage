import type { RgbaImage } from '../../shared/image/rgba';
import type { AlignmentSettings, Box, Clip, PreviewSettings } from '../../shared/store/types';

/** Where an anchor image came from. `sample-project` is the anchor of the full sample sprite project. */
export type AnchorSource = 'sample' | 'sample-project' | 'upload' | 'generated';

/** What the anchor check found in the alpha channel (pixels, never the image itself). */
export interface AnchorStats {
  /** Pixels with alpha 0. */
  transparent: number;
  /** Pixels with alpha 1..254. */
  partial: number;
  /** Pixels with alpha 255. */
  opaque: number;
  /** Pixels the pipeline treats as figure (alpha 16 or more). */
  content: number;
  /** Tight box around the figure, or null when nothing is visible. */
  bounds: Box | null;
  /** True when the figure reaches the image border, so it may be cropped. */
  touchesEdge: boolean;
}

/** An anchor image that has not been approved yet. Images are never edited in place. */
export interface AnchorCandidate {
  source: AnchorSource;
  /** Sample name, uploaded file name, or the prompt. */
  label: string;
  image: RgbaImage;
  /** SHA-256 of the raw RGBA bytes. */
  hash: string;
  stats: AnchorStats;
  sampleId?: string;
  fileName?: string;
  prompt?: string;
  createdAt: number;
}

/** The project's one approved anchor: the identity reference for every strip. */
export interface ApprovedAnchor extends AnchorCandidate {
  /** The asset id the anchor has when the project is saved. */
  assetId: string;
  approvedAt: number;
}

/** A strip image kept as imported; the slicer reads it, nothing rewrites it. */
export interface StripSource {
  assetId: string;
  sampleId?: string;
  image: RgbaImage;
  hash: string;
}

/** A store `Clip` plus the aligned frame pixels its `frameAssetIds` will point at. */
export interface EditorClip extends Clip {
  frames: RgbaImage[];
  frameHashes: string[];
}

export type WizardStepId = 'anchor' | 'strips' | 'slice' | 'preview' | 'repair' | 'export';

export interface SpriteProjectState {
  projectId: string;
  name: string;
  /** `new` starts empty; `sample-project` was filled from the full sample project. */
  origin: 'new' | 'sample-project';
  /** True once the project was written to IndexedDB and has not changed since. */
  saved: boolean;
  step: WizardStepId;
  anchor: ApprovedAnchor | null;
  /** How many times an image was approved in this editing session (a replacement counts). */
  anchorApprovals: number;
  candidate: AnchorCandidate | null;
  strips: StripSource[];
  clips: EditorClip[];
  alignment: AlignmentSettings;
  preview: PreviewSettings;
}
