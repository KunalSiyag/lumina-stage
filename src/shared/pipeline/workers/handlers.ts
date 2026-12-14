import { decodeImage } from '../../image/decode';
import { encodePng } from '../../export/png';
import { rgbaHash } from '../../image/hash';
import type { RgbaImage } from '../../image/rgba';
import { alignClips } from '../align';
import { alphaBounds, alphaStats } from '../alpha';
import { drawLayoutGuide } from '../guide';
import { extractFrames, sliceFrames, sliceStrip } from '../slice';
import { toErrorPayload, type WorkerRequest, type WorkerResponse } from './protocol';

export interface HandledRequest {
  response: WorkerResponse;
  /** Buffers the response owns outright; the worker moves them instead of copying. */
  transfer: ArrayBuffer[];
}

function buffersOf(images: readonly RgbaImage[]): ArrayBuffer[] {
  return images.map((image) => image.data.buffer as ArrayBuffer);
}

async function run(request: WorkerRequest): Promise<{ result: unknown; transfer: ArrayBuffer[] }> {
  switch (request.op) {
    case 'decode': {
      const { bytes } = request.payload;
      const image = await decodeImage(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
      return { result: { image, hash: await rgbaHash(image) }, transfer: buffersOf([image]) };
    }
    case 'slice':
      return { result: sliceStrip(request.payload.image, request.payload.options), transfer: [] };
    case 'sliceFrames': {
      const sliced = sliceFrames(request.payload.image, request.payload.options);
      return { result: sliced, transfer: buffersOf(sliced.frames) };
    }
    case 'extractFrames': {
      const frames = extractFrames(request.payload.image, request.payload.boxes);
      return { result: frames, transfer: buffersOf(frames) };
    }
    case 'alignClips': {
      const results = alignClips(request.payload.clips, request.payload.options);
      return { result: results, transfer: buffersOf(results.flatMap((r) => r.frames.map((f) => f.image))) };
    }
    case 'bounds':
      return { result: alphaBounds(request.payload.image), transfer: [] };
    case 'alphaStats':
      return { result: alphaStats(request.payload.image), transfer: [] };
    case 'layoutGuide': {
      const guide = drawLayoutGuide(request.payload.frameCount);
      return { result: guide, transfer: buffersOf([guide.image]) };
    }
    case 'encodePng': {
      const bytes = encodePng(request.payload.image);
      return { result: { bytes }, transfer: [bytes.buffer] };
    }
    default:
      throw new TypeError(`Unknown pipeline operation "${String((request as { op?: unknown }).op)}".`);
  }
}

/** The whole behaviour of the pipeline worker. It never throws: a failure becomes a response with `ok: false`. */
export async function handleRequest(request: WorkerRequest): Promise<HandledRequest> {
  const id = (request as { id: number }).id;
  try {
    const { result, transfer } = await run(request);
    return { response: { id, ok: true, result }, transfer };
  } catch (error) {
    return { response: { id, ok: false, error: toErrorPayload(error) }, transfer: [] };
  }
}
