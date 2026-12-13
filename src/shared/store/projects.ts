import { getStudioDb } from './db';
import { StoreError, toStoreError } from './errors';
import { newClipId, newProjectId } from './ids';
import { ACTIVE_PROJECT_KEY } from './keyval';
import { runTransaction } from './tx';
import {
  PRUNABLE_KINDS,
  referencedAssetIds,
  validateAssetInput,
  validateProject,
} from './validate';
import type {
  AlignmentSettings,
  AssetInput,
  Clip,
  LoadedProject,
  PreviewSettings,
  Project,
  ProjectListItem,
  SpriteProject,
} from './types';

export const DEFAULT_ALIGNMENT: AlignmentSettings = {
  cell: null,
  pivot: { x: 0.5, y: 1 },
  horizontal: 'box-center',
  scaleReference: 'median',
  padding: 0,
  baselineOffset: 0,
};

export const DEFAULT_PREVIEW: PreviewSettings = { fps: 12, loop: true, activeClipId: null };

export function createClip(init: Pick<Clip, 'name'> & Partial<Omit<Clip, 'name'>>): Clip {
  return {
    id: newClipId(),
    stripAssetId: null,
    requestedCount: 4,
    boxes: [],
    manualBoxes: null,
    frameAssetIds: [],
    fps: 12,
    loop: true,
    ...init,
  };
}

/** A new in-memory sprite project with default alignment and preview settings; nothing is written. */
export function createSpriteProject(
  init: Pick<SpriteProject, 'name' | 'thumbnail'> & Partial<Omit<SpriteProject, 'name' | 'thumbnail' | 'kind'>>,
): SpriteProject {
  const now = Date.now();
  return {
    id: newProjectId(),
    createdAt: now,
    updatedAt: now,
    settings: {},
    anchorAssetId: null,
    clips: [],
    alignment: structuredClone(DEFAULT_ALIGNMENT),
    preview: { ...DEFAULT_PREVIEW },
    ...init,
    kind: 'sprite',
  };
}

export interface SaveProjectOptions {
  /** New or replaced PNG assets of this project. Assets already stored and unchanged need not be passed again. */
  assets?: readonly AssetInput[];
  /** Also delete this project's anchor, strip and frame assets that the record no longer references. */
  prune?: boolean;
  /** Also make this the active project (same transaction). */
  makeActive?: boolean;
  /** Clock override for tests. */
  now?: number;
}

/**
 * Writes the project record and its assets in one transaction: either everything is stored or nothing
 * is. Every asset id the record references must exist for this project after the write, otherwise the
 * save is refused with `missing_asset`. Returns the stored record (trimmed name, stamped times).
 */
export async function saveProject(project: Project, options: SaveProjectOptions = {}): Promise<Project> {
  validateProject(project);
  const inputs = options.assets ?? [];
  if (new Set(inputs.map((asset) => asset.id)).size !== inputs.length) {
    throw new StoreError('invalid', 'The same asset id was passed twice.');
  }
  for (const asset of inputs) await validateAssetInput(asset);

  const now = options.now ?? Date.now();
  const referenced = referencedAssetIds(project);

  return runTransaction(['projects', 'assets', 'keyval'], 'readwrite', async (tx) => {
    const projects = tx.objectStore('projects');
    const assets = tx.objectStore('assets');
    const existing = await projects.get(project.id);
    if (existing && existing.kind !== project.kind) {
      throw new StoreError('invalid', `Project ${project.id} is a ${existing.kind} project and cannot change kind.`);
    }

    for (const asset of inputs) {
      const prior = await assets.get(asset.id);
      if (prior && prior.projectId !== project.id) {
        throw new StoreError('invalid', `Asset ${asset.id} belongs to another project.`);
      }
      await assets.put({
        id: asset.id,
        projectId: project.id,
        kind: asset.kind,
        blob: asset.blob,
        meta: asset.meta,
        createdAt: prior?.createdAt ?? now,
      });
    }

    for (const id of referenced) {
      const asset = await assets.get(id);
      if (asset?.projectId !== project.id) {
        throw new StoreError('missing_asset', `Project ${project.id} references asset ${id}, which is not stored for it.`);
      }
    }

    if (options.prune) {
      const owned = await assets.index('byProject').getAll(project.id);
      for (const asset of owned) {
        if (!referenced.has(asset.id) && (PRUNABLE_KINDS as readonly string[]).includes(asset.kind)) {
          await assets.delete(asset.id);
        }
      }
    }

    const stored: Project = { ...project, name: project.name.trim(), createdAt: existing?.createdAt ?? now, updatedAt: now };
    await projects.put(stored);
    if (options.makeActive) await tx.objectStore('keyval').put(project.id, ACTIVE_PROJECT_KEY);
    return stored;
  });
}

export async function getProject(id: string): Promise<Project | undefined> {
  const db = await getStudioDb();
  return db.get('projects', id).catch((error: unknown) => {
    throw toStoreError(error);
  });
}

/** Most recently updated first. Thumbnails are included; frame and strip PNGs are not read. */
export async function listProjects(): Promise<ProjectListItem[]> {
  const db = await getStudioDb();
  const all = await db.getAll('projects').catch((error: unknown) => {
    throw toStoreError(error);
  });
  return all
    .map((project) => ({
      id: project.id,
      name: project.name,
      kind: project.kind,
      createdAt: project.createdAt,
      updatedAt: project.updatedAt,
      thumbnail: project.thumbnail,
      clipCount: project.clips.length,
      frameCount: project.clips.reduce((sum, clip) => sum + clip.frameAssetIds.length, 0),
    }))
    .sort((a, b) => b.updatedAt - a.updatedAt || b.createdAt - a.createdAt || a.id.localeCompare(b.id));
}

/** The record plus all of its asset blobs. `undefined` when no such project exists. */
export async function loadProject(id: string): Promise<LoadedProject | undefined> {
  const db = await getStudioDb();
  try {
    const tx = db.transaction(['projects', 'assets'], 'readonly');
    const [project, owned] = await Promise.all([
      tx.objectStore('projects').get(id),
      tx.objectStore('assets').index('byProject').getAll(id),
      tx.done,
    ]);
    if (!project) return undefined;
    const assets = new Map(owned.map((asset) => [asset.id, asset]));
    const missingAssetIds = [...referencedAssetIds(project)].filter((assetId) => !assets.has(assetId));
    return { project, assets, missingAssetIds };
  } catch (error) {
    throw toStoreError(error);
  }
}

export interface DeleteProjectResult {
  deleted: boolean;
  assets: number;
}

/**
 * Removes one project, all of its assets and, when it was active, the active pointer. Other projects
 * are untouched. Ledger entries stay: they record what was spent, not what exists.
 */
export async function deleteProject(id: string): Promise<DeleteProjectResult> {
  return runTransaction(['projects', 'assets', 'keyval'], 'readwrite', async (tx) => {
    const assets = tx.objectStore('assets');
    const keys = await assets.index('byProject').getAllKeys(id);
    for (const key of keys) await assets.delete(key);
    const projects = tx.objectStore('projects');
    const deleted = (await projects.get(id)) !== undefined;
    await projects.delete(id);
    const keyval = tx.objectStore('keyval');
    if ((await keyval.get(ACTIVE_PROJECT_KEY)) === id) await keyval.delete(ACTIVE_PROJECT_KEY);
    return { deleted, assets: keys.length };
  });
}

export async function getActiveProjectId(): Promise<string | null> {
  const db = await getStudioDb();
  const id: unknown = await db.get('keyval', ACTIVE_PROJECT_KEY).catch((error: unknown) => {
    throw toStoreError(error);
  });
  return typeof id === 'string' ? id : null;
}

/** `null` clears the pointer. An id that is not a stored project is refused with `not_found`. */
export async function setActiveProjectId(id: string | null): Promise<void> {
  await runTransaction(['projects', 'keyval'], 'readwrite', async (tx) => {
    const keyval = tx.objectStore('keyval');
    if (id === null) {
      await keyval.delete(ACTIVE_PROJECT_KEY);
      return;
    }
    if ((await tx.objectStore('projects').get(id)) === undefined) {
      throw new StoreError('not_found', `No saved project has id ${id}.`);
    }
    await keyval.put(id, ACTIVE_PROJECT_KEY);
  });
}

/** Loads the active project, or `undefined` (and clears a dangling pointer) when there is none. */
export async function restoreActiveProject(): Promise<LoadedProject | undefined> {
  const id = await getActiveProjectId();
  if (id === null) return undefined;
  const loaded = await loadProject(id);
  if (!loaded) await setActiveProjectId(null);
  return loaded;
}
