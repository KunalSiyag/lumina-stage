import type { LedgerEntry } from '../gemini/types';

export type { LedgerEntry };

export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

/** Only sprite projects exist today; add a variant to `Project` when another tool persists its own kind. */
export type ProjectKind = 'sprite';

export type AssetKind = 'anchor' | 'strip' | 'frame' | 'sheet' | 'normal' | 'tile' | 'photo' | 'export';

export const ASSET_KINDS: readonly AssetKind[] = [
  'anchor',
  'strip',
  'frame',
  'sheet',
  'normal',
  'tile',
  'photo',
  'export',
];

/** Integer pixel rectangle in the source strip image, origin top-left. */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Clip {
  id: string;
  name: string;
  /** The untouched strip image this clip was sliced from; `null` for a clip built from single frames. */
  stripAssetId: string | null;
  /** Frame count asked of the generator or expected by the user; the slicer may find another count. */
  requestedCount: number;
  /** Slicer result in reading order. */
  boxes: Box[];
  /** Editor result. `null` means "no override"; an array replaces `boxes` verbatim, order included. */
  manualBoxes: Box[] | null;
  /** Aligned frame PNGs in playback order (asset kind `frame`). */
  frameAssetIds: string[];
  fps: number;
  loop: boolean;
}

export type HorizontalMode = 'box-center' | 'alpha-centroid';
export type ScaleReference = 'median' | 'max' | 'none';

export interface AlignmentSettings {
  /** Shared cell size of every clip; `null` until the project has been aligned once. */
  cell: { w: number; h: number } | null;
  /** Normalised pivot inside the cell; bottom-centre is `{ x: 0.5, y: 1 }`. */
  pivot: { x: number; y: number };
  horizontal: HorizontalMode;
  scaleReference: ScaleReference;
  padding: number;
  baselineOffset: number;
}

export interface PreviewSettings {
  fps: number;
  loop: boolean;
  activeClipId: string | null;
}

export interface SpriteProject {
  id: string;
  name: string;
  kind: 'sprite';
  /** Set by the store on every save; `createdAt` is kept from the first save. */
  createdAt: number;
  updatedAt: number;
  /** Free-form extension bag for tool settings that have no typed field yet. */
  settings: Record<string, JsonValue>;
  thumbnail: Blob;
  anchorAssetId: string | null;
  /** Strip assets held by the project (including strips not yet turned into clips). */
  stripAssetIds?: string[];
  clips: Clip[];
  alignment: AlignmentSettings;
  preview: PreviewSettings;
}

export type Project = SpriteProject;

export interface AssetMeta {
  w: number;
  h: number;
  [key: string]: JsonValue | undefined;
}

export interface AssetRecord {
  id: string;
  projectId: string;
  kind: AssetKind;
  /** Always a PNG; decode to RGBA on demand. */
  blob: Blob;
  meta: AssetMeta;
  createdAt: number;
}

/** What a caller hands to `saveProject`; the store fills in `projectId` and `createdAt`. */
export interface AssetInput {
  id: string;
  kind: AssetKind;
  blob: Blob;
  meta: AssetMeta;
}

export interface ProjectListItem {
  id: string;
  name: string;
  kind: ProjectKind;
  createdAt: number;
  updatedAt: number;
  thumbnail: Blob;
  clipCount: number;
  frameCount: number;
}

export interface LoadedProject {
  project: Project;
  assets: Map<string, AssetRecord>;
  /** Referenced asset ids that are not in the store (a damaged project); empty when intact. */
  missingAssetIds: string[];
}

/** Typed settings in the `keyval` store. Add a field here to add a key. */
export interface KeyvalSchema {
  activeProjectId: string;
}

export interface LedgerTotals {
  calls: number;
  succeeded: number;
  failed: number;
  estimatedCostUsd: number;
  chargedCostUsd: number;
}
