import { newAssetId } from '../../shared/store/ids';
import { sampleUrl } from '../samples/manifest';
import { useSamples } from '../samples/samplesStore';
import { messageOf } from './failure';
import { MAX_ANCHOR_BYTES, decodeBytes } from './pipeline';
import { useSprite } from './spriteStore';
import { useStripFlow, type StripLocalWork } from './stripFlow';
import { runSlicer } from './stripSlicing';
import type { StripSource } from './types';

/** Runs one local import. Only one runs at a time, and a failure shows its reason and changes nothing else. */
async function runLocal(work: StripLocalWork, task: () => Promise<void>): Promise<void> {
  const flow = useStripFlow;
  if (flow.getState().busy !== null || flow.getState().generation.status === 'running') return;
  flow.setState({ busy: work, importError: null, notice: null });
  try {
    await task();
  } catch (error) {
    flow.setState({ importError: messageOf(error) });
  } finally {
    flow.setState({ busy: null });
  }
}

/** Adds a decoded strip to the project, makes it the active one and slices it. */
export async function adoptStrip(strip: Omit<StripSource, 'assetId' | 'createdAt'>): Promise<StripSource> {
  const added: StripSource = { ...strip, assetId: newAssetId(), createdAt: Date.now() };
  useSprite.getState().addStrip(added);
  await runSlicer(added.assetId);
  return added;
}

/** Strip samples the sample library offers, as manifest assets of kind `strip`. */
export function sampleStrips() {
  return (useSamples.getState().manifest?.assets ?? []).filter((asset) => asset.kind === 'strip');
}

/**
 * A bundled strip becomes the active strip, decoded to its native RGBA and sliced; it never calls Google.
 * Choosing a sample the project already holds selects that strip instead of adding a duplicate.
 */
export function loadSampleStrip(sampleId: string): Promise<void> {
  return runLocal('sample', async () => {
    const held = useSprite.getState().strips.find((strip) => strip.sampleId === sampleId);
    if (held) {
      useSprite.getState().selectStrip(held.assetId);
      useStripFlow.setState({ notice: 'That sample strip is already in this project, so it is shown again instead of being added twice.' });
      return;
    }
    await useSamples.getState().load();
    const { manifest, error } = useSamples.getState();
    if (!manifest) throw new Error(`The sample library could not load: ${error ?? 'no manifest'}.`);
    const asset = manifest.assets.find((candidate) => candidate.id === sampleId && candidate.kind === 'strip');
    if (!asset) throw new Error(`The sample manifest has no strip "${sampleId}".`);
    const url = sampleUrl(asset.file);
    const response = await globalThis.fetch(url);
    if (!response.ok) throw new Error(`The sample file ${url} answered HTTP ${response.status}.`);
    const { image, hash } = await decodeBytes(new Uint8Array(await response.arrayBuffer()), 'a strip');
    if (image.width !== asset.width || image.height !== asset.height) {
      throw new Error(`${url} decodes to ${image.width}x${image.height}, but the manifest says ${asset.width}x${asset.height}.`);
    }
    await adoptStrip({ origin: 'sample', sampleId: asset.id, label: asset.name, image, hash, requestedCount: asset.frameCount });
  });
}

/** An uploaded image becomes the active strip at its native size. The file is read in this browser and goes nowhere else. */
export function importStripFile(file: File): Promise<void> {
  return runLocal('upload', async () => {
    if (file.size > MAX_ANCHOR_BYTES) throw new RangeError(`${file.name} is larger than 25 MB.`);
    let decoded;
    try {
      decoded = await decodeBytes(new Uint8Array(await file.arrayBuffer()), 'a strip');
    } catch (error) {
      if (error instanceof RangeError) throw error;
      throw new Error(`${file.name} could not be read as an image: ${messageOf(error)}`, { cause: error });
    }
    await adoptStrip({ origin: 'upload', label: file.name, fileName: file.name, image: decoded.image, hash: decoded.hash, requestedCount: useStripFlow.getState().frameCount });
  });
}
