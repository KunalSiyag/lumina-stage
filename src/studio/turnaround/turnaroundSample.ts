import { rgbaHash } from '../../shared/image/hash';
import type { Box, RgbaImage } from '../../shared/image/rgba';
import { createPipelineClient, type WorkerClient } from '../../shared/pipeline/workers';
import { loadManifest, sampleUrl, type SampleManifest } from '../samples/manifest';
import { orderByDirection, type TurnaroundDirection } from './directions';

export const SAMPLE_TURNAROUND_ID = 'fox-turnaround';

export interface TurnaroundView {
  direction: TurnaroundDirection;
  /** Position of the view in the source sheet, left to right. */
  sheetIndex: number;
  /** The figure's alpha box in the source sheet. */
  sourceBox: Box;
  /** Always exactly the set's cell size, feet on the shared baseline. */
  image: RgbaImage;
  /** SHA-256 of the raw RGBA bytes of `image`. */
  hash: string;
  /** Visible extent inside the cell. */
  bounds: Box;
}

export interface TurnaroundSource {
  kind: 'sample';
  sampleId: string;
  name: string;
  file: string;
  /** Direction labels in source-sheet order. */
  sheetDirections: string[];
}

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

  const { result, frames } = await client.call('sliceFrames', { image, options: { requested: asset.frameCount } });
  if (result.status !== 'match') {
    throw new Error(`The turnaround sheet has ${result.found} figures, but the manifest lists ${result.requested} views.`);
  }

  // Source scale is kept: the views were drawn at one scale, so only the cell and the baseline are unified.
  const [aligned] = await client.call(
    'alignClips',
    { clips: [frames], options: { anchorHeight: 1, settings: { scaleReference: 'none', horizontal: 'box-center' } } },
    frames.map((frame) => frame.data.buffer as ArrayBuffer),
  );
  const alignedFrames = aligned!.frames;
  alignedFrames.forEach((frame, index) => {
    if (frame.empty || !frame.outputBounds) throw new Error(`Turnaround view ${index + 1} has no visible pixels.`);
  });

  const ordered = orderByDirection(alignedFrames, asset.directions);
  const views = await Promise.all(
    ordered.map(async ({ direction, sheetIndex, item }): Promise<TurnaroundView> => ({
      direction,
      sheetIndex,
      sourceBox: result.boxes[sheetIndex]!,
      image: item.image,
      hash: await rgbaHash(item.image),
      bounds: item.outputBounds!,
    })),
  );

  return {
    source: { kind: 'sample', sampleId: asset.id, name: asset.name, file: asset.file, sheetDirections: [...asset.directions] },
    cell: { ...aligned!.cell },
    views,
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
