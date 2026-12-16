export const MANIFEST_URL = 'demo/manifest.json';

/** Relative to the document so the static build works below any subpath. */
export function sampleUrl(file: string): string {
  return `demo/${file}`;
}

export interface SampleAsset {
  id: string;
  file: string;
  kind: string;
  name: string;
  width: number;
  height: number;
  frameCount: number;
  /** Hub route slugs of the tools that use this asset. */
  consumers: string[];
  tags: string[];
  animation?: string;
  directions?: string[];
  pairsWith?: string;
  /** Id of the depth-map asset that pairs with a scene asset. */
  depth?: string;
  /** How the paired depth map encodes z; only on depth assets. */
  depthMode?: 'rgb24' | 'gray8';
  /** The depth scale the z values live on; only on depth assets. */
  zMin?: number;
  zMax?: number;
}

export interface SampleProvenance {
  origin: string;
  tool: string;
  created: string;
  thirdPartyIP: boolean;
  statement: string;
}

export interface SampleManifest {
  name: string;
  note: string;
  provenance: SampleProvenance;
  assets: SampleAsset[];
}

function record(value: unknown, where: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError(`Sample manifest: ${where} must be an object.`);
  }
  return value as Record<string, unknown>;
}

function text(source: Record<string, unknown>, field: string, where: string): string {
  const value = source[field];
  if (typeof value !== 'string' || value === '') throw new TypeError(`Sample manifest: ${where}.${field} must be text.`);
  return value;
}

function count(source: Record<string, unknown>, field: string, where: string): number {
  const value = source[field];
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 1) {
    throw new TypeError(`Sample manifest: ${where}.${field} must be a positive number.`);
  }
  return value;
}

/** Like `count` but any finite value passes: a depth scale can start at z = 0. */
function finite(source: Record<string, unknown>, field: string, where: string): number {
  const value = source[field];
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new TypeError(`Sample manifest: ${where}.${field} must be a finite number.`);
  }
  return value;
}

function strings(source: Record<string, unknown>, field: string, where: string): string[] {
  const value = source[field];
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string')) {
    throw new TypeError(`Sample manifest: ${where}.${field} must be a list of text.`);
  }
  return value as string[];
}

function parseAsset(raw: unknown, index: number): SampleAsset {
  const where = `assets[${index}]`;
  const source = record(raw, where);
  const asset: SampleAsset = {
    id: text(source, 'id', where),
    file: text(source, 'file', where),
    kind: text(source, 'kind', where),
    name: text(source, 'name', where),
    width: count(source, 'width', where),
    height: count(source, 'height', where),
    frameCount: count(source, 'frameCount', where),
    consumers: strings(source, 'consumers', where),
    tags: strings(source, 'tags', where),
  };
  if (typeof source.animation === 'string') asset.animation = source.animation;
  if (source.directions !== undefined) asset.directions = strings(source, 'directions', where);
  if (typeof source.pairsWith === 'string') asset.pairsWith = source.pairsWith;
  if (source.depth !== undefined) asset.depth = text(source, 'depth', where);
  if (source.depthMode !== undefined) {
    const mode = text(source, 'depthMode', where);
    if (mode !== 'rgb24' && mode !== 'gray8') {
      throw new TypeError(`Sample manifest: ${where}.depthMode must be "rgb24" or "gray8", got "${mode}".`);
    }
    asset.depthMode = mode;
  }
  if (source.zMin !== undefined) asset.zMin = finite(source, 'zMin', where);
  if (source.zMax !== undefined) asset.zMax = finite(source, 'zMax', where);
  if ((asset.depthMode === undefined) !== (asset.zMin === undefined) || (asset.depthMode === undefined) !== (asset.zMax === undefined)) {
    throw new TypeError(`Sample manifest: ${where} needs depthMode, zMin and zMax together.`);
  }
  return asset;
}

export function parseManifest(json: unknown): SampleManifest {
  const root = record(json, 'root');
  const provenance = record(root.provenance, 'provenance');
  if (!Array.isArray(root.assets)) throw new TypeError('Sample manifest: assets must be a list.');
  return {
    name: text(root, 'name', 'root'),
    note: text(root, 'note', 'root'),
    provenance: {
      origin: text(provenance, 'origin', 'provenance'),
      tool: text(provenance, 'tool', 'provenance'),
      created: text(provenance, 'created', 'provenance'),
      thirdPartyIP: provenance.thirdPartyIP === true,
      statement: text(provenance, 'statement', 'provenance'),
    },
    assets: root.assets.map(parseAsset),
  };
}

export async function loadManifest(): Promise<SampleManifest> {
  const response = await globalThis.fetch(MANIFEST_URL);
  if (!response.ok) throw new Error(`The sample manifest answered HTTP ${response.status}.`);
  return parseManifest(await response.json());
}

/** Distinct consumer slugs in first-seen order. */
export function manifestConsumers(manifest: SampleManifest): string[] {
  const seen: string[] = [];
  for (const asset of manifest.assets) {
    for (const consumer of asset.consumers) if (!seen.includes(consumer)) seen.push(consumer);
  }
  return seen;
}

export function assetsForConsumer(manifest: SampleManifest, consumer: string): SampleAsset[] {
  return manifest.assets.filter((asset) => asset.consumers.includes(consumer));
}
