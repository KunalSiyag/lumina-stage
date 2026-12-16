import {
  DEFAULT_ALIGNMENT,
  createClip,
  createSpriteProject,
  getProject,
  listProjects,
  loadProject,
  newAssetId,
  saveProject,
  type AssetInput,
  type JsonValue,
  type Project,
} from '../../shared/store';
import { rgbaHash } from '../../shared/image/hash';
import type { RgbaImage } from '../../shared/image/rgba';
import type { WorkerClient } from '../../shared/pipeline/workers';
import { studioDatabaseExists } from '../library/dbProbe';
import { buildProjectThumbnail } from '../library/projectCodec';
import { TURNAROUND_DIRECTIONS, isTurnaroundDirection, type TurnaroundDirection } from './directions';
import type { TurnaroundReferenceInfo, TurnaroundSet, TurnaroundView } from './turnaroundSample';

/** Name of the one clip that holds the eight views of a saved turnaround, in viewer order. */
export const TURNAROUND_CLIP_NAME = 'turnaround';
const TURNAROUND_FPS = 4;

/**
 * What marks a saved sprite project as a turnaround (`settings.turnaround`). The views live as the frames of one
 * clip, so every sprite tool can open the project as it is.
 */
export interface TurnaroundSettings {
  version: 1;
  /** Viewer order of the clip frames. */
  directions: TurnaroundDirection[];
  /** Left-to-right order of the figures on the returned sheet. */
  sheetDirections: string[];
  /** Sheet position of each view, in viewer order. */
  sheetIndexes: number[];
  reference: TurnaroundReferenceInfo;
  prompt: string;
  interactionId: string | null;
  createdAt: number;
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

const isString = (value: unknown): value is string => typeof value === 'string';

/** Reads `settings.turnaround`; null when the project is not a turnaround or the record is damaged. */
export function readTurnaroundSettings(settings: Record<string, JsonValue>): TurnaroundSettings | null {
  const raw = record(settings.turnaround);
  if (!raw || raw.version !== 1) return null;
  const directions = raw.directions;
  const sheetDirections = raw.sheetDirections;
  const sheetIndexes = raw.sheetIndexes;
  const reference = record(raw.reference);
  if (
    !Array.isArray(directions) ||
    directions.length !== TURNAROUND_DIRECTIONS.length ||
    !directions.every((label) => isString(label) && isTurnaroundDirection(label)) ||
    !Array.isArray(sheetDirections) ||
    !sheetDirections.every(isString) ||
    !Array.isArray(sheetIndexes) ||
    sheetIndexes.length !== directions.length ||
    !sheetIndexes.every((value) => Number.isInteger(value)) ||
    !reference ||
    (reference.source !== 'sample' && reference.source !== 'saved') ||
    !isString(reference.projectId) ||
    !isString(reference.name) ||
    !isString(reference.hash)
  ) {
    return null;
  }
  return {
    version: 1,
    directions: directions as TurnaroundDirection[],
    sheetDirections: [...(sheetDirections as string[])],
    sheetIndexes: [...(sheetIndexes as number[])],
    reference: { source: reference.source, projectId: reference.projectId, name: reference.name, hash: reference.hash },
    prompt: isString(raw.prompt) ? raw.prompt : '',
    interactionId: isString(raw.interactionId) ? raw.interactionId : null,
    createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : 0,
  };
}

function settingsJson(settings: TurnaroundSettings): JsonValue {
  return {
    version: settings.version,
    directions: [...settings.directions],
    sheetDirections: [...settings.sheetDirections],
    sheetIndexes: [...settings.sheetIndexes],
    reference: { ...settings.reference },
    prompt: settings.prompt,
    interactionId: settings.interactionId,
    createdAt: settings.createdAt,
  };
}

async function pngBlob(client: WorkerClient, image: RgbaImage): Promise<Blob> {
  const { bytes } = await client.call('encodePng', { image });
  return new Blob([bytes], { type: 'image/png' });
}

export interface SaveTurnaroundInput {
  /** Minted before the call so the ledger entry and the saved project share one id. */
  projectId: string;
  name: string;
  /** The image Google returned, untouched. */
  sheet: RgbaImage;
  sheetDirections: readonly string[];
  cell: { w: number; h: number };
  views: readonly TurnaroundView[];
  reference: TurnaroundReferenceInfo & { image: RgbaImage; label: string };
  prompt: string;
  interactionId: string | null;
}

/**
 * Stores a generated turnaround as a new sprite project: the reference as its anchor, the returned sheet as its
 * strip and the eight aligned views, in viewer order, as the frames of one clip. One transaction; the active
 * project of the Sprite Generator is left alone.
 */
export async function saveGeneratedTurnaround(input: SaveTurnaroundInput, client: WorkerClient): Promise<Project> {
  const createdAt = Date.now();
  const [anchorBlob, sheetBlob, ...frameBlobs] = await Promise.all([
    pngBlob(client, input.reference.image),
    pngBlob(client, input.sheet),
    ...input.views.map((view) => pngBlob(client, view.image)),
  ]);
  const anchorId = newAssetId();
  const sheetId = newAssetId();
  const frameIds = input.views.map(() => newAssetId());
  const sheetHash = await rgbaHash(input.sheet);

  const assets: AssetInput[] = [
    {
      id: anchorId,
      kind: 'anchor',
      blob: anchorBlob!,
      meta: {
        w: input.reference.image.width,
        h: input.reference.image.height,
        rgbaHash: input.reference.hash,
        source: input.reference.source === 'sample' ? 'sample' : 'upload',
        label: input.reference.label,
        ...(input.reference.source === 'sample' ? { sampleId: 'fox-anchor' } : {}),
        approvedAt: createdAt,
      },
    },
    {
      id: sheetId,
      kind: 'strip',
      blob: sheetBlob!,
      meta: {
        w: input.sheet.width,
        h: input.sheet.height,
        rgbaHash: sheetHash,
        origin: 'generated',
        label: 'Turnaround sheet',
        requestedCount: input.views.length,
        prompt: input.prompt,
      },
    },
    ...input.views.map(
      (view, index): AssetInput => ({
        id: frameIds[index]!,
        kind: 'frame',
        blob: frameBlobs[index]!,
        meta: { w: view.image.width, h: view.image.height, rgbaHash: view.hash, direction: view.direction },
      }),
    ),
  ];

  const clip = createClip({
    name: TURNAROUND_CLIP_NAME,
    stripAssetId: sheetId,
    requestedCount: input.views.length,
    boxes: input.views.map((view) => ({ ...view.sourceBox })),
    frameAssetIds: frameIds,
    fps: TURNAROUND_FPS,
    loop: true,
  });
  const front = input.views.find((view) => view.direction === 'S') ?? input.views[0]!;
  const settings: TurnaroundSettings = {
    version: 1,
    directions: input.views.map((view) => view.direction),
    sheetDirections: [...input.sheetDirections],
    sheetIndexes: input.views.map((view) => view.sheetIndex),
    reference: {
      source: input.reference.source,
      projectId: input.reference.projectId,
      name: input.reference.name,
      hash: input.reference.hash,
    },
    prompt: input.prompt,
    interactionId: input.interactionId,
    createdAt,
  };
  const project = createSpriteProject({
    id: input.projectId,
    name: input.name,
    thumbnail: await buildProjectThumbnail(front.image, frameBlobs[input.views.indexOf(front)]!),
    anchorAssetId: anchorId,
    stripAssetIds: [sheetId],
    clips: [clip],
    alignment: { ...structuredClone(DEFAULT_ALIGNMENT), cell: { ...input.cell }, scaleReference: 'none', horizontal: 'box-center' },
    preview: { fps: TURNAROUND_FPS, loop: true, activeClipId: clip.id },
    settings: { origin: 'new', turnaround: settingsJson(settings) },
  });
  return saveProject(project, { assets });
}

export interface SavedTurnaroundItem {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  thumbnail: Blob;
  referenceName: string;
}

/** Saved projects that hold a turnaround, newest first. Never creates the database. */
export async function listSavedTurnarounds(): Promise<SavedTurnaroundItem[]> {
  if (!(await studioDatabaseExists())) return [];
  const items = await listProjects();
  const projects = await Promise.all(items.map((item) => getProject(item.id)));
  const out: SavedTurnaroundItem[] = [];
  for (const project of projects) {
    if (!project) continue;
    const settings = readTurnaroundSettings(project.settings);
    if (!settings) continue;
    out.push({
      id: project.id,
      name: project.name,
      createdAt: project.createdAt,
      updatedAt: project.updatedAt,
      thumbnail: project.thumbnail,
      referenceName: settings.reference.name,
    });
  }
  return out;
}

/** Decodes a saved turnaround back into the viewer's eight views, checking every frame against its stored hash. */
export async function loadSavedTurnaround(projectId: string, client: WorkerClient): Promise<TurnaroundSet> {
  const loaded = await loadProject(projectId);
  if (!loaded) throw new Error(`The saved turnaround "${projectId}" is not in this browser any more.`);
  const { project, assets } = loaded;
  const settings = readTurnaroundSettings(project.settings);
  if (!settings) throw new Error(`"${project.name}" is not a turnaround project.`);
  const clip = project.clips.find((candidate) => candidate.name === TURNAROUND_CLIP_NAME);
  if (!clip || clip.frameAssetIds.length !== settings.directions.length) {
    throw new Error(`"${project.name}" does not hold ${settings.directions.length} turnaround views.`);
  }
  const cell = project.alignment.cell;
  if (!cell) throw new Error(`"${project.name}" has no view size.`);

  const views = await Promise.all(
    clip.frameAssetIds.map(async (assetId, index): Promise<TurnaroundView> => {
      const asset = assets.get(assetId);
      if (!asset) throw new Error(`View ${settings.directions[index]} of "${project.name}" is missing from this browser.`);
      const bytes = new Uint8Array(await asset.blob.arrayBuffer());
      const { image } = await client.call('decode', { bytes }, [bytes.buffer]);
      if (image.width !== cell.w || image.height !== cell.h) {
        throw new Error(`View ${settings.directions[index]} of "${project.name}" is ${image.width}x${image.height}, not ${cell.w}x${cell.h}.`);
      }
      const bounds = await client.call('bounds', { image });
      if (!bounds) throw new Error(`View ${settings.directions[index]} of "${project.name}" has no visible pixels.`);
      return {
        direction: settings.directions[index]!,
        sheetIndex: settings.sheetIndexes[index]!,
        sourceBox: { ...(clip.boxes[index] ?? { x: 0, y: 0, w: cell.w, h: cell.h }) },
        image,
        hash: await rgbaHash(image),
        bounds,
      };
    }),
  );
  const order = views.map((view) => view.direction);
  if (order.join(',') !== TURNAROUND_DIRECTIONS.join(',')) {
    throw new Error(`"${project.name}" stores its views as ${order.join(', ')}, not in viewer order.`);
  }
  return {
    source: {
      kind: 'generated',
      projectId: project.id,
      name: project.name,
      sheetDirections: settings.sheetDirections,
      reference: settings.reference,
      createdAt: settings.createdAt,
    },
    cell: { ...cell },
    views,
  };
}
