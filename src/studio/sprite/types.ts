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

/** Where a strip came from. `sample-project` strips belong to the full sample sprite project. */
export type StripOrigin = 'sample' | 'sample-project' | 'upload' | 'generated';

/** A strip image kept exactly as imported or generated; the slicer reads it, nothing rewrites it. */
export interface StripSource {
  assetId: string;
  sampleId?: string;
  image: RgbaImage;
  /** SHA-256 of the native RGBA bytes, taken when the strip was decoded. */
  hash: string;
  origin: StripOrigin;
  /** Sample name, uploaded file name, or the animation prompt. */
  label: string;
  fileName?: string;
  prompt?: string;
  /** How many frames the strip should hold. The slicer compares it with what it finds; it never trims or pads to it. */
  requestedCount: number;
  createdAt: number;
}

/** A store `Clip` plus the aligned frame pixels its `frameAssetIds` will point at. */
export interface EditorClip extends Clip {
  frames: RgbaImage[];
  frameHashes: string[];
  /** Un-aligned source frames kept in memory so changing alignment settings never re-resamples aligned pixels. */
  sourceFrames?: RgbaImage[];
  /** Strip-wide uniform scale factor applied by the aligner. */
  scale?: number;
  /** Clip height mapped to the anchor's visible height. */
  referenceHeight?: number;
  /** Lowest visible row (alpha >= 16) in each aligned frame, or -1 for an empty frame. */
  footYs?: number[];
  /** Scaled visible height of each aligned frame. */
  outputHeights?: number[];
  /** Baseline row of the shared cell on which feet rest. */
  baselineY?: number;
}

export type WizardStepId = 'anchor' | 'strips' | 'slice' | 'preview' | 'repair' | 'pixel' | 'export';

export interface SpriteProjectState {
  projectId: string;
  name: string;
  /** `new` starts empty; `sample-project` was filled from the full sample project. */
  origin: 'new' | 'sample-project';
  /** True once the project was written to IndexedDB and has not changed since. */
  saved: boolean;
  /** True once this project exists in IndexedDB (even if edited since the last save). */
  persisted: boolean;
  createdAt: number | null;
  updatedAt: number | null;
  step: WizardStepId;
  anchor: ApprovedAnchor | null;
  /** How many times an image was approved in this editing session (a replacement counts). */
  anchorApprovals: number;
  candidate: AnchorCandidate | null;
  strips: StripSource[];
  /** The strip shown in the strips step; null when there are no strips. */
  activeStripId: string | null;
  clips: EditorClip[];
  alignment: AlignmentSettings;
  preview: PreviewSettings;
}
