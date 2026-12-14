import { decodePngBytes, isPng } from '../../shared/image/decode';
import { rgbaHash } from '../../shared/image/hash';
import { studioDatabaseExists } from './dbProbe';
import {
  getActiveProjectId,
  getProject,
  listProjects,
  loadProject,
  type AlignmentSettings,
  type AssetKind,
  type Box,
  type PreviewSettings,
  type ProjectKind,
} from '../../shared/store';

export interface BlobDigest {
  bytes: number;
  type: string;
  width: number;
  height: number;
  rgbaHash: string;
  sha256: string;
}

export interface ProjectSummaryRecord {
  id: string;
  name: string;
  kind: ProjectKind;
  createdAt: number;
  updatedAt: number;
  active: boolean;
  anchorAssetId: string | null;
  stripAssetIds: string[];
  clipCount: number;
  frameCount: number;
  clips: Array<{
    id: string;
    name: string;
    stripAssetId: string | null;
    requestedCount: number;
    boxes: Box[];
    manualBoxes: Box[] | null;
    frameAssetIds: string[];
    frameCount: number;
    fps: number;
    loop: boolean;
  }>;
  alignment: AlignmentSettings;
  preview: PreviewSettings;
  thumbnail: BlobDigest;
}

export interface AssetHashEntry extends BlobDigest {
  id: string;
  kind: AssetKind;
}

export interface ProjectAssetHashesRecord {
  projectId: string;
  found: boolean;
  active: boolean;
  missingAssetIds: string[];
  thumbnail: BlobDigest | null;
  anchor: AssetHashEntry | null;
  strips: AssetHashEntry[];
  clips: Array<{
    id: string;
    name: string;
    stripAssetId: string | null;
    fps: number;
    loop: boolean;
    boxes: Box[];
    manualBoxes: Box[] | null;
    frames: AssetHashEntry[];
  }>;
  assets: Record<string, AssetHashEntry>;
}

async function sha256Bytes(bytes: Uint8Array): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error('SHA-256 hashing needs a secure context (https or localhost).');
  const digest = await subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function inspectBlob(blob: Blob): Promise<BlobDigest> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const sha256 = await sha256Bytes(bytes);
  if (isPng(bytes)) {
    try {
      const decoded = decodePngBytes(bytes);
      return {
        bytes: blob.size,
        type: blob.type || 'image/png',
        width: decoded.width,
        height: decoded.height,
        rgbaHash: await rgbaHash(decoded),
        sha256,
      };
    } catch {
      // Fall through with zero dimensions for a corrupt PNG.
    }
  }
  return { bytes: blob.size, type: blob.type, width: 0, height: 0, rgbaHash: '', sha256 };
}

/** `window.__studio.read.projects()` (architecture.md §13): read-only JSON summary of every saved project in IndexedDB. */
export async function readProjects(): Promise<ProjectSummaryRecord[]> {
  if (!(await studioDatabaseExists())) return [];
  const [items, activeId] = await Promise.all([listProjects(), getActiveProjectId()]);
  const out: ProjectSummaryRecord[] = [];
  for (const item of items) {
    const full = await getProject(item.id);
    if (!full) continue;
    const thumbnail = await inspectBlob(full.thumbnail);
    out.push({
      id: full.id,
      name: full.name,
      kind: full.kind,
      createdAt: full.createdAt,
      updatedAt: full.updatedAt,
      active: full.id === activeId,
      anchorAssetId: full.anchorAssetId,
      stripAssetIds: full.stripAssetIds ? [...full.stripAssetIds] : [],
      clipCount: full.clips.length,
      frameCount: full.clips.reduce((total, clip) => total + clip.frameAssetIds.length, 0),
      clips: full.clips.map((clip) => ({
        id: clip.id,
        name: clip.name,
        stripAssetId: clip.stripAssetId,
        requestedCount: clip.requestedCount,
        boxes: clip.boxes.map((box) => ({ ...box })),
        manualBoxes: clip.manualBoxes ? clip.manualBoxes.map((box) => ({ ...box })) : null,
        frameAssetIds: [...clip.frameAssetIds],
        frameCount: clip.frameAssetIds.length,
        fps: clip.fps,
        loop: clip.loop,
      })),
      alignment: structuredClone(full.alignment),
      preview: { ...full.preview },
      thumbnail,
    });
  }
  return out;
}

/** `window.__studio.read.assetHashes(projectId)` (architecture.md §13): read-only RGBA & PNG hashes for one saved project. */
export async function readAssetHashes(projectId: string): Promise<ProjectAssetHashesRecord> {
  if (!(await studioDatabaseExists())) {
    return {
      projectId,
      found: false,
      active: false,
      missingAssetIds: [],
      thumbnail: null,
      anchor: null,
      strips: [],
      clips: [],
      assets: {},
    };
  }
  const [loaded, activeId] = await Promise.all([loadProject(projectId), getActiveProjectId()]);
  if (!loaded) {
    return {
      projectId,
      found: false,
      active: false,
      missingAssetIds: [],
      thumbnail: null,
      anchor: null,
      strips: [],
      clips: [],
      assets: {},
    };
  }

  const { project, assets, missingAssetIds } = loaded;
  const thumbnail = await inspectBlob(project.thumbnail);

  const inspected = new Map<string, AssetHashEntry>();
  for (const [id, record] of assets.entries()) {
    const digest = await inspectBlob(record.blob);
    inspected.set(id, { id, kind: record.kind, ...digest });
  }

  const anchor = project.anchorAssetId ? (inspected.get(project.anchorAssetId) ?? null) : null;
  const stripIds: string[] = [];
  const pushStrip = (id: string | null | undefined) => {
    if (id && !stripIds.includes(id)) stripIds.push(id);
  };
  for (const id of project.stripAssetIds ?? []) pushStrip(id);
  for (const clip of project.clips) pushStrip(clip.stripAssetId);
  for (const record of assets.values()) {
    if (record.kind === 'strip') pushStrip(record.id);
  }
  const strips = stripIds.map((id) => inspected.get(id)).filter((entry): entry is AssetHashEntry => entry !== undefined);

  const clips = project.clips.map((clip) => ({
    id: clip.id,
    name: clip.name,
    stripAssetId: clip.stripAssetId,
    fps: clip.fps,
    loop: clip.loop,
    boxes: clip.boxes.map((box) => ({ ...box })),
    manualBoxes: clip.manualBoxes ? clip.manualBoxes.map((box) => ({ ...box })) : null,
    frames: clip.frameAssetIds.map((id) => inspected.get(id)).filter((entry): entry is AssetHashEntry => entry !== undefined),
  }));

  return {
    projectId: project.id,
    found: true,
    active: project.id === activeId,
    missingAssetIds: [...missingAssetIds],
    thumbnail,
    anchor,
    strips,
    clips,
    assets: Object.fromEntries(inspected.entries()),
  };
}

/** `window.__studio.read.activeProjectId()` (architecture.md §13): reads the stored active project pointer. */
export async function readActiveProjectId(): Promise<string | null> {
  if (!(await studioDatabaseExists())) return null;
  return getActiveProjectId();
}
