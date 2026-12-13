import type { RgbaImage } from '../../shared/image/rgba';
import { createPipelineClient, type WorkerClient } from '../../shared/pipeline/workers';
import type { AnchorCandidate, AnchorStats } from './types';

/** Largest image the anchor step accepts, in pixels (4096 x 4096). */
export const MAX_ANCHOR_PIXELS = 4096 * 4096;
/** Largest file the anchor step reads, in bytes. */
export const MAX_ANCHOR_BYTES = 25 * 1024 * 1024;

let shared: WorkerClient | null = null;

/** One pipeline worker for the whole Sprite Generator; it is created on the first call and kept. */
export function pipelineClient(): WorkerClient {
  shared ??= createPipelineClient();
  return shared;
}

export function touchesEdge(bounds: AnchorStats['bounds'], image: Pick<RgbaImage, 'width' | 'height'>): boolean {
  if (!bounds) return false;
  return bounds.x === 0 || bounds.y === 0 || bounds.x + bounds.w === image.width || bounds.y + bounds.h === image.height;
}

/** Counts the alpha channel in the worker, so the page never loops over pixels. */
export async function inspectAnchor(image: RgbaImage): Promise<AnchorStats> {
  const census = await pipelineClient().call('alphaStats', { image });
  return {
    transparent: census.transparent,
    partial: census.partial,
    opaque: census.opaque,
    content: census.content,
    bounds: census.bounds,
    touchesEdge: touchesEdge(census.bounds, image),
  };
}

export type CandidateMeta = Pick<AnchorCandidate, 'source' | 'label'> & Partial<Pick<AnchorCandidate, 'sampleId' | 'fileName' | 'prompt'>>;

/**
 * Decodes image bytes to exact straight RGBA in the worker and checks its alpha. The bytes are transferred
 * to the worker, so pass an array that owns its buffer.
 */
export async function candidateFromBytes(bytes: Uint8Array, meta: CandidateMeta): Promise<AnchorCandidate> {
  const { image, hash } = await pipelineClient().call('decode', { bytes }, [bytes.buffer]);
  if (image.width * image.height > MAX_ANCHOR_PIXELS) {
    throw new RangeError(`The image is ${image.width} x ${image.height}, which is more than the 4096 x 4096 pixels an anchor can use.`);
  }
  return { ...meta, image, hash, stats: await inspectAnchor(image), createdAt: Date.now() };
}

export function bytesFromBase64(data: string): Uint8Array {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
