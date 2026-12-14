import { StoreError } from './errors';
import {
  ASSET_KINDS,
  type AssetInput,
  type Box,
  type Clip,
  type Project,
} from './types';

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function invalid(message: string): never {
  throw new StoreError('invalid', message);
}

const isPositiveInt = (value: unknown): value is number => Number.isInteger(value) && (value as number) > 0;
const isNonNegativeInt = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0;
const isPositiveFinite = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0;
const isFraction = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
const isNonEmptyString = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';

function checkBoxes(boxes: unknown, where: string): asserts boxes is Box[] {
  if (!Array.isArray(boxes)) invalid(`${where} must be an array of boxes.`);
  boxes.forEach((box: Partial<Box> | null, index) => {
    const ok =
      box !== null &&
      typeof box === 'object' &&
      isNonNegativeInt(box.x) &&
      isNonNegativeInt(box.y) &&
      isPositiveInt(box.w) &&
      isPositiveInt(box.h);
    if (!ok) invalid(`${where}[${index}] must be an integer box with x, y >= 0 and w, h >= 1.`);
  });
}

function checkClip(clip: Clip, index: number): void {
  const where = `Clip ${index}`;
  if (!isNonEmptyString(clip.id)) invalid(`${where} needs an id.`);
  if (!isNonEmptyString(clip.name)) invalid(`${where} needs a name.`);
  if (clip.stripAssetId !== null && !isNonEmptyString(clip.stripAssetId)) invalid(`${where} has a bad strip asset id.`);
  if (!isPositiveInt(clip.requestedCount)) invalid(`${where} requestedCount must be a positive integer.`);
  checkBoxes(clip.boxes, `${where} boxes`);
  if (clip.manualBoxes !== null) checkBoxes(clip.manualBoxes, `${where} manualBoxes`);
  if (!Array.isArray(clip.frameAssetIds) || !clip.frameAssetIds.every(isNonEmptyString)) {
    invalid(`${where} frameAssetIds must be an array of asset ids.`);
  }
  if (!isPositiveFinite(clip.fps)) invalid(`${where} fps must be a positive number.`);
  if (typeof clip.loop !== 'boolean') invalid(`${where} loop must be a boolean.`);
}

/** Structural checks only; asset references are verified against the store inside the save transaction. */
export function validateProject(project: Project): void {
  if (!isNonEmptyString(project.id)) invalid('A project needs an id.');
  if (!isNonEmptyString(project.name)) invalid('A project needs a name.');
  if (project.kind !== 'sprite') invalid(`Unknown project kind "${String(project.kind)}".`);
  if (!(project.thumbnail instanceof Blob) || project.thumbnail.size === 0) {
    invalid('A project needs a non-empty thumbnail image.');
  }
  if (typeof project.settings !== 'object' || project.settings === null || Array.isArray(project.settings)) {
    invalid('Project settings must be an object.');
  }
  if (project.anchorAssetId !== null && !isNonEmptyString(project.anchorAssetId)) invalid('Bad anchor asset id.');
  if (
    project.stripAssetIds !== undefined &&
    (!Array.isArray(project.stripAssetIds) || !project.stripAssetIds.every(isNonEmptyString))
  ) {
    invalid('Project stripAssetIds must be an array of asset ids.');
  }

  const { alignment, preview, clips } = project;
  const { cell, pivot } = alignment;
  if (cell !== null && !(isPositiveInt(cell.w) && isPositiveInt(cell.h))) {
    invalid('Alignment cell must be null or a positive integer size.');
  }
  if (!(isFraction(pivot.x) && isFraction(pivot.y))) invalid('Alignment pivot must be within 0..1.');
  if (alignment.horizontal !== 'box-center' && alignment.horizontal !== 'alpha-centroid') {
    invalid('Unknown alignment horizontal mode.');
  }
  if (!['median', 'max', 'none'].includes(alignment.scaleReference)) invalid('Unknown alignment scale reference.');
  if (!isNonNegativeInt(alignment.padding)) invalid('Alignment padding must be a non-negative integer.');
  if (!Number.isFinite(alignment.baselineOffset)) invalid('Alignment baseline offset must be a number.');

  if (!Array.isArray(clips)) invalid('Project clips must be an array.');
  clips.forEach(checkClip);
  const ids = new Set(clips.map((clip) => clip.id));
  if (ids.size !== clips.length) invalid('Clip ids must be unique within a project.');

  if (!isPositiveFinite(preview.fps)) invalid('Preview fps must be a positive number.');
  if (typeof preview.loop !== 'boolean') invalid('Preview loop must be a boolean.');
  if (preview.activeClipId !== null && !ids.has(preview.activeClipId)) {
    invalid('Preview activeClipId must name a clip of this project.');
  }
}

/** Every asset id a project record points at. */
export function referencedAssetIds(project: Project): Set<string> {
  const ids = new Set<string>();
  if (project.anchorAssetId) ids.add(project.anchorAssetId);
  for (const id of project.stripAssetIds ?? []) ids.add(id);
  for (const clip of project.clips) {
    if (clip.stripAssetId) ids.add(clip.stripAssetId);
    for (const id of clip.frameAssetIds) ids.add(id);
  }
  return ids;
}

/** Asset kinds a project record references directly, and therefore the only kinds `prune` may delete. */
export const PRUNABLE_KINDS = ['anchor', 'strip', 'frame'] as const;

/** Runs before the transaction opens, because reading a Blob is not an IndexedDB request. */
export async function validateAssetInput(asset: AssetInput): Promise<void> {
  if (!isNonEmptyString(asset.id)) invalid('An asset needs an id.');
  if (!ASSET_KINDS.includes(asset.kind)) invalid(`Unknown asset kind "${String(asset.kind)}".`);
  if (!isPositiveInt(asset.meta?.w) || !isPositiveInt(asset.meta?.h)) {
    invalid(`Asset ${asset.id} needs positive integer meta.w and meta.h.`);
  }
  if (!(asset.blob instanceof Blob) || asset.blob.size === 0) invalid(`Asset ${asset.id} has no image data.`);
  if (asset.blob.type !== 'image/png') invalid(`Asset ${asset.id} must be an image/png Blob.`);
  const head = new Uint8Array(await asset.blob.slice(0, PNG_SIGNATURE.length).arrayBuffer());
  if (!PNG_SIGNATURE.every((byte, index) => head[index] === byte)) {
    invalid(`Asset ${asset.id} is not a PNG file.`);
  }
}
