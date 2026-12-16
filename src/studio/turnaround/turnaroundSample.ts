import type { WorkerClient } from '../../shared/pipeline/workers';
import { createPipelineClient } from '../../shared/pipeline/workers';
import { loadManifest, sampleUrl, type SampleManifest } from '../samples/manifest';
import { TurnaroundSheetError, viewsFromSheet, type TurnaroundView } from './turnaroundBuild';

export type { TurnaroundView } from './turnaroundBuild';

export const SAMPLE_TURNAROUND_ID = 'fox-turnaround';

export interface SampleTurnaroundSource {
  kind: 'sample';
  sampleId: string;
  name: string;
  file: string;
  /** Direction labels in source-sheet order. */
  sheetDirections: string[];
}

/** The approved image a generated turnaround was drawn from. */
export interface TurnaroundReferenceInfo {
  source: 'sample' | 'saved';
  projectId: string;
  name: string;
  hash: string;
}

export interface GeneratedTurnaroundSource {
  kind: 'generated';
  /** The saved project that holds the views. */
  projectId: string;
  name: string;
  sheetDirections: string[];
  reference: TurnaroundReferenceInfo;
  createdAt: number;
}

export type TurnaroundSource = SampleTurnaroundSource | GeneratedTurnaroundSource;

/** Eight views in viewer order (N, NE, E, SE, S, SW, W, NW), all on one cell with a shared bottom-centre pivot. */
export interface TurnaroundSet {
  source: TurnaroundSource;
  cell: { w: number; h: number };
  views: TurnaroundView[];
}

export interface BuildTurnaroundOptions {
  manifest?: SampleManifest;
  /** A worker client the caller owns; it is left running. */
  client?: WorkerClient;
  createClient?: () => WorkerClient;
}

async function build(client: WorkerClient, manifest: SampleManifest): Promise<TurnaroundSet> {
  const asset = manifest.assets.find((candidate) => candidate.id === SAMPLE_TURNAROUND_ID);
  if (!asset) throw new Error(`The sample manifest has no "${SAMPLE_TURNAROUND_ID}" asset.`);
  if (!asset.directions || asset.directions.length !== asset.frameCount) {
    throw new Error(`The sample manifest lists ${asset.directions?.length ?? 0} directions for ${asset.frameCount} views of "${asset.id}".`);
  }
  const url = sampleUrl(asset.file);
  const response = await globalThis.fetch(url);
  if (!response.ok) throw new Error(`The sample file ${url} answered HTTP ${response.status}.`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const { image } = await client.call('decode', { bytes }, [bytes.buffer]);
  if (image.width !== asset.width || image.height !== asset.height) {
    throw new Error(`${url} decodes to ${image.width}x${image.height}, but the manifest says ${asset.width}x${asset.height}.`);
  }

  let sheet;
  try {
    sheet = await viewsFromSheet(client, image, asset.directions);
  } catch (error) {
    if (error instanceof TurnaroundSheetError) {
      throw new Error(`The turnaround sheet has ${error.found} figures, but the manifest lists ${error.requested} views.`, { cause: error });
    }
    throw error;
  }

  return {
    source: { kind: 'sample', sampleId: asset.id, name: asset.name, file: asset.file, sheetDirections: [...asset.directions] },
    cell: sheet.cell,
    views: sheet.views,
  };
}

/**
 * Decodes the bundled turnaround sheet, cuts it by alpha components, puts every view on one shared cell and
 * reorders the views from sheet order into viewer order by their manifest labels. All pixel work runs in the
 * pipeline worker.
 */
export async function buildSampleTurnaround(options: BuildTurnaroundOptions = {}): Promise<TurnaroundSet> {
  const owned = options.client === undefined;
  const client = options.client ?? (options.createClient ?? createPipelineClient)();
  try {
    return await build(client, options.manifest ?? (await loadManifest()));
  } finally {
    if (owned) client.terminate();
  }
}
