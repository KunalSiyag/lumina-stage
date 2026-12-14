import { rgbaHash } from '../../shared/image/hash';
import { describeResult, type SliceResult } from '../../shared/pipeline/slice';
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
  setSlice(assetId, { state: 'running', result: null, frames: [], frameHashes: [], alpha: null, error: null });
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
    setSlice(assetId, { state: 'ready', result: withRequested(result, current.requestedCount), frames, frameHashes, alpha, error: null });
  } catch (error) {
    setSlice(assetId, { state: 'failed', result: null, frames: [], frameHashes: [], alpha: null, error: messageOf(error) });
  } finally {
    inFlight.delete(assetId);
  }
}

/** Slices a strip the first time it is shown; a strip that already has a slice state (even a failed one) is left alone. */
export function ensureSlice(assetId: string): Promise<void> {
  if (useStripFlow.getState().slices[assetId]) return Promise.resolve();
  return runSlicer(assetId);
}

/** The slice of one strip as the page and the automation surface read it: the requested count always comes from the strip. */
export function sliceView(assetId: string): (SliceState & { result: SliceResult | null }) | null {
  const slice = useStripFlow.getState().slices[assetId];
  const strip = useSprite.getState().strips.find((entry) => entry.assetId === assetId);
  if (!slice || !strip) return null;
  return slice.result ? { ...slice, result: withRequested(slice.result, strip.requestedCount) } : slice;
}
