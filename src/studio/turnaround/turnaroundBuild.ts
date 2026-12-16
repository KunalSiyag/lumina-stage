import { rgbaHash } from '../../shared/image/hash';
import type { Box, RgbaImage } from '../../shared/image/rgba';
import type { WorkerClient } from '../../shared/pipeline/workers';
import { orderByDirection, type TurnaroundDirection } from './directions';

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

export interface SheetViews {
  cell: { w: number; h: number };
  /** Viewer order: N, NE, E, SE, S, SW, W, NW. */
  views: TurnaroundView[];
}

/** The sheet does not hold one separate figure per expected view. */
export class TurnaroundSheetError extends Error {
  readonly found: number;
  readonly requested: number;

  constructor(found: number, requested: number) {
    super(`The sheet holds ${found} ${found === 1 ? 'figure' : 'figures'} where ${requested} separate views were expected.`);
    this.name = 'TurnaroundSheetError';
    this.found = found;
    this.requested = requested;
  }
}

/**
 * Cuts a turnaround sheet by alpha components (never by a nominal grid), puts every view on one shared cell with
 * its feet on one baseline at source scale, and reorders the views from sheet order into viewer order by their
 * labels. `labels[i]` names the i-th figure from the left. All pixel work runs in the pipeline worker.
 */
export async function viewsFromSheet(client: WorkerClient, image: RgbaImage, labels: readonly string[]): Promise<SheetViews> {
  const { result, frames } = await client.call('sliceFrames', { image, options: { requested: labels.length } });
  if (result.status !== 'match') throw new TurnaroundSheetError(result.found, labels.length);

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

  const ordered = orderByDirection(alignedFrames, labels);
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
  return { cell: { ...aligned!.cell }, views };
}
