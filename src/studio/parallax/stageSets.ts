import type { DepthMode } from '../../shared/pipeline/depth';

/** The stage's own set manifest, read-only; the five shipped sets are the diorama's fixtures. */
export const STAGE_SETS_URL = 'sets/manifest.json';

export interface StageSetEntry {
  id: string;
  /** Short pill label, matching the stage's own set pills. */
  name: string;
  depthMode: DepthMode;
  colorFile: string;
  depthFile: string;
  zMin: number;
  zMax: number;
  width: number;
  height: number;
}

function text(source: Record<string, unknown>, field: string, where: string): string {
  const value = source[field];
  if (typeof value !== 'string' || value === '') throw new TypeError(`Stage manifest: ${where}.${field} must be text.`);
  return value;
}

function number(source: Record<string, unknown>, field: string, where: string): number {
  const value = source[field];
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new TypeError(`Stage manifest: ${where}.${field} must be a finite number.`);
  }
  return value;
}

/** Document-relative URL of one set's colour or depth file, so the build works below a subpath. */
export function stageSetUrl(set: StageSetEntry, kind: 'color' | 'depth'): string {
  return `sets/${set.id}/${kind === 'color' ? set.colorFile : set.depthFile}`;
}

/**
 * Parses the stage sets manifest into the entries the diorama needs. Only the fields the viewer
 * reads are validated; rig and grading fields stay untouched for the stage's own page.
 */
export function parseStageSets(json: unknown): StageSetEntry[] {
  if (typeof json !== 'object' || json === null || !Array.isArray((json as { sets?: unknown }).sets)) {
    throw new TypeError('Stage manifest: root.sets must be a list.');
  }
  const sets = (json as { sets: unknown[] }).sets;
  if (sets.length === 0) throw new TypeError('Stage manifest: root.sets must list at least one set.');
  return sets.map((entry, index) => {
    if (typeof entry !== 'object' || entry === null) throw new TypeError(`Stage manifest: sets[${index}] must be an object.`);
    const source = entry as Record<string, unknown>;
    const where = `sets[${index}] ${String(source.id ?? index)}`;
    const files = source.files;
    if (typeof files !== 'object' || files === null) throw new TypeError(`Stage manifest: ${where}.files must be an object.`);
    const fileMap = files as Record<string, unknown>;
    const depthMode = text(source, 'depthMode', where);
    if (depthMode !== 'rgb24' && depthMode !== 'gray8') {
      throw new TypeError(`Stage manifest: ${where}.depthMode must be "rgb24" or "gray8", got "${depthMode}".`);
    }
    const set: StageSetEntry = {
      id: text(source, 'id', where),
      name: typeof source.shortName === 'string' && source.shortName !== '' ? source.shortName : text(source, 'name', where),
      depthMode,
      colorFile: text(fileMap, 'color', `${where}.files`),
      depthFile: text(fileMap, 'depth', `${where}.files`),
      zMin: number(source, 'zMin', where),
      zMax: number(source, 'zMax', where),
      width: number(source, 'width', where),
      height: number(source, 'height', where),
    };
    if (set.zMax <= set.zMin) {
      throw new TypeError(`Stage manifest: ${where} needs zMax > zMin, got ${set.zMin}..${set.zMax}.`);
    }
    return set;
  });
}

/** Fetches and parses the shipped stage sets. */
export async function loadStageSets(): Promise<StageSetEntry[]> {
  const response = await globalThis.fetch(STAGE_SETS_URL);
  if (!response.ok) throw new Error(`The stage manifest answered HTTP ${response.status}.`);
  return parseStageSets(await response.json());
}
