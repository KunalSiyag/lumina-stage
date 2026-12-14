import { rgbaHash } from '../../shared/image/hash';
import type { Box } from '../../shared/image/rgba';
import { describeResult, resolveBoxes, validateBoxes, type SliceResult } from '../../shared/pipeline/slice';
import { cloneBoxes } from './boxOps';
import { messageOf } from './failure';
import { pipelineClient } from './pipeline';
import { useSprite } from './spriteStore';
import { useStripFlow, type SliceState } from './stripFlow';

const inFlight = new Set<string>();

/** The same slicer result judged against another requested count. The boxes and frames are the ones the slicer found. */
export function withRequested(result: SliceResult, requested: number): SliceResult {
  return { ...result, requested, ...describeResult(requested, result.found) };
}

function setSlice(assetId: string, slice: SliceState): void {
  useStripFlow.setState((state) => ({ slices: { ...state.slices, [assetId]: slice } }));
}

/**
 * Cuts one strip into cells by its alpha components, never by the nominal grid. The strip's pixels are copied
 * into the worker and stay untouched; a failure is kept on the slice state and the strip stays in the project.
 */
export async function runSlicer(assetId: string): Promise<void> {
  const strip = useSprite.getState().strips.find((entry) => entry.assetId === assetId);
  if (!strip || inFlight.has(assetId)) return;
  inFlight.add(assetId);
  setSlice(assetId, {
    state: 'running',
    result: null,
    autoFrames: [],
    autoFrameHashes: [],
    manualBoxes: null,
    frames: [],
    frameHashes: [],
    alpha: null,
    error: null,
  });
  try {
    const client = pipelineClient();
    const [{ result, frames }, alpha] = await Promise.all([
      client.call('sliceFrames', { image: strip.image, options: { requested: strip.requestedCount } }),
      client.call('alphaStats', { image: strip.image }),
    ]);
    const frameHashes = await Promise.all(frames.map(rgbaHash));
    const current = useSprite.getState().strips.find((entry) => entry.assetId === assetId);
    if (!current || current.hash !== strip.hash) {
      useStripFlow.setState((state) => ({ slices: Object.fromEntries(Object.entries(state.slices).filter(([id]) => id !== assetId)) }));
      return;
    }
    setSlice(assetId, {
      state: 'ready',
      result: withRequested(result, current.requestedCount),
      autoFrames: frames,
      autoFrameHashes: frameHashes,
      manualBoxes: null,
      frames,
      frameHashes,
      alpha,
      error: null,
    });
  } catch (error) {
    setSlice(assetId, {
      state: 'failed',
      result: null,
      autoFrames: [],
      autoFrameHashes: [],
      manualBoxes: null,
      frames: [],
      frameHashes: [],
      alpha: null,
      error: messageOf(error),
    });
  } finally {
    inFlight.delete(assetId);
  }
}

/**
 * Applies user-entered manual boxes verbatim (exact coordinates and exact order) by cropping frames in the
 * worker with `extractFrames`. Automatic slicer results stay intact for Reset; re-slicing is never forced.
 */
export async function applyStripManualBoxes(assetId: string, boxes: readonly Box[]): Promise<void> {
  const strip = useSprite.getState().strips.find((entry) => entry.assetId === assetId);
  if (!strip) throw new Error('That strip is no longer in the project.');
  const copied = cloneBoxes(boxes);
  if (copied.length === 0) throw new RangeError('Add at least one box before applying.');
  const issues = validateBoxes(copied, strip.image.width, strip.image.height);
  if (issues.length > 0) throw new RangeError(`Box ${issues[0]!.index + 1}: ${issues[0]!.message}`);

  const client = pipelineClient();
  const existing = useStripFlow.getState().slices[assetId];
  const [frames, alpha] = await Promise.all([
    client.call('extractFrames', { image: strip.image, boxes: copied }),
    existing?.alpha ? Promise.resolve(existing.alpha) : client.call('alphaStats', { image: strip.image }),
  ]);
  const frameHashes = await Promise.all(frames.map(rgbaHash));
  const autoResult: SliceResult = existing?.result ?? {
    boxes: [],
    requested: strip.requestedCount,
    found: 0,
    ...describeResult(strip.requestedCount, 0),
    rows: 0,
    specksDropped: 0,
    partsMerged: 0,
    strays: 0,
    joinDistance: 0,
    speckArea: 0,
  };
  setSlice(assetId, {
    state: 'ready',
    result: autoResult,
    autoFrames: existing?.autoFrames ?? [],
    autoFrameHashes: existing?.autoFrameHashes ?? [],
    manualBoxes: copied,
    frames,
    frameHashes,
    alpha,
    error: null,
  });
  useSprite.setState({ saved: false });
}

/** Clears manual boxes on one strip and restores the automatic slicer's boxes and frames immediately. */
export function resetStripManualBoxes(assetId: string): void {
  const existing = useStripFlow.getState().slices[assetId];
  if (!existing || existing.manualBoxes === null) return;
  setSlice(assetId, {
    ...existing,
    manualBoxes: null,
    frames: existing.autoFrames,
    frameHashes: existing.autoFrameHashes,
  });
  useSprite.setState({ saved: false });
}

/** Slices a strip the first time it is shown; a strip that already has a slice state (including manual boxes) is left alone. */
export function ensureSlice(assetId: string): Promise<void> {
  if (useStripFlow.getState().slices[assetId]) return Promise.resolve();
  return runSlicer(assetId);
}

export interface EffectiveSliceView extends SliceState {
  mode: 'auto' | 'manual';
  autoBoxes: Box[];
  /** Effective result: boxes and count reflect manualBoxes when applied, judged against the strip's requested count. */
  result: SliceResult | null;
}

/** The slice of one strip as the page and the automation surface read it: manual boxes override verbatim when applied. */
export function sliceView(assetId: string): EffectiveSliceView | null {
  const slice = useStripFlow.getState().slices[assetId];
  const strip = useSprite.getState().strips.find((entry) => entry.assetId === assetId);
  if (!slice || !strip) return null;
  if (!slice.result) {
    return { ...slice, mode: slice.manualBoxes !== null ? 'manual' : 'auto', autoBoxes: [], result: null };
  }
  const autoBoxes = cloneBoxes(slice.result.boxes);
  const effectiveBoxes = resolveBoxes(autoBoxes, slice.manualBoxes);
  const found = effectiveBoxes.length;
  const result: SliceResult = {
    ...slice.result,
    boxes: effectiveBoxes,
    requested: strip.requestedCount,
    found,
    ...describeResult(strip.requestedCount, found),
  };
  return {
    ...slice,
    mode: slice.manualBoxes !== null ? 'manual' : 'auto',
    autoBoxes,
    result,
  };
}
