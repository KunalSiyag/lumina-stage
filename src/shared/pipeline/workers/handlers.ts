import { decodeImage } from '../../image/decode';
import { encodePng } from '../../export/png';
import { rgbaHash } from '../../image/hash';
import { cropImage, type RgbaImage } from '../../image/rgba';
import { alignClips, alignSingleFrame } from '../align';
import { alphaBounds, alphaStats } from '../alpha';
import { composeTileset } from '../autotile';
import { measureSeams } from '../seam';
import { drawLayoutGuide } from '../guide';
import { convertNanoBananaNormal, flipNormalGreen, inflateNormalMap } from '../normals';
import { applyCellPatch, applyLocalCellEdit, buildCellMask, inspectBinaryMask } from '../repair';
import { extractFrames, sliceFrames, sliceStrip } from '../slice';
import { decodeDepthMap, splitDepthBands } from '../depth';
import { cutout } from '../chroma';
import { buildCycle, buildPhotoCycles } from '../cycles';
import { detectGrid, pixelizeCharacter } from '../pixelize';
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
    case 'alignSingleFrame': {
      const { frame, scale, cell, settings } = request.payload;
      const aligned = alignSingleFrame(frame, { scale, cell, settings });
      const hash = await rgbaHash(aligned.frame.image);
      return { result: { ...aligned, hash }, transfer: buffersOf([aligned.frame.image]) };
    }
    case 'buildCellMask': {
      const { width, height, box } = request.payload;
      const mask = buildCellMask(width, height, box);
      const inspection = inspectBinaryMask(mask);
      const [pngBytes, hash] = await Promise.all([Promise.resolve(encodePng(mask)), rgbaHash(mask)]);
      return { result: { mask, pngBytes, hash, inspection }, transfer: [...buffersOf([mask]), pngBytes.buffer] };
    }
    case 'applyCellPatch': {
      const { strip, patch, box, allowResize } = request.payload;
      const nextStrip = applyCellPatch(strip, patch, box, { allowResize });
      const cellFrame = cropImage(nextStrip, box);
      const [hash, cellHash] = await Promise.all([rgbaHash(nextStrip), rgbaHash(cellFrame)]);
      return { result: { strip: nextStrip, hash, cellFrame, cellHash }, transfer: buffersOf([nextStrip, cellFrame]) };
    }
    case 'localCellEdit': {
      const { strip, box, op } = request.payload;
      const nextStrip = applyLocalCellEdit(strip, box, op);
      const cellFrame = cropImage(nextStrip, box);
      const [hash, cellHash] = await Promise.all([rgbaHash(nextStrip), rgbaHash(cellFrame)]);
      return { result: { strip: nextStrip, hash, cellFrame, cellHash }, transfer: buffersOf([nextStrip, cellFrame]) };
    }
    case 'convertNormals': {
      const { rawNormal, sprite, options } = request.payload;
      const image = convertNanoBananaNormal(rawNormal, sprite, options);
      return { result: { image, hash: await rgbaHash(image) }, transfer: buffersOf([image]) };
    }
    case 'inflateNormals': {
      const { sprite, options } = request.payload;
      const image = inflateNormalMap(sprite, options);
      return { result: { image, hash: await rgbaHash(image) }, transfer: buffersOf([image]) };
    }
    case 'flipNormalGreen': {
      const image = flipNormalGreen(request.payload.normalMap);
      return { result: { image, hash: await rgbaHash(image) }, transfer: buffersOf([image]) };
    }
    case 'seamCheck':
      return { result: measureSeams(request.payload.image), transfer: [] };
    case 'composeTiles': {
      const { material, layout, options } = request.payload;
      const composed = composeTileset(material, layout, options);
      return {
        result: { sheet: composed.sheet, manifest: composed.manifest },
        transfer: buffersOf([composed.sheet]),
      };
    }
    case 'decodeDepth': {
      const { image, mode, zMin, zMax } = request.payload;
      const map = decodeDepthMap(image, { mode, zMin, zMax });
      return { result: map, transfer: [map.values.buffer as ArrayBuffer] };
    }
    case 'splitDepthBands': {
      const { color, depth, options } = request.payload;
      const result = splitDepthBands(color, depth, options);
      return {
        result,
        transfer: result.layers.map((layer) => layer.image.data.buffer as ArrayBuffer),
      };
    }
    case 'cutout': {
      const { image, options } = request.payload;
      const result = cutout(image, options);
      return { result, transfer: [result.image.data.buffer as ArrayBuffer] };
    }
    case 'buildCycle': {
      const { image, kind, options } = request.payload;
      const result = buildCycle(image, kind, options);
      return { result, transfer: buffersOf(result.frames) };
    }
    case 'buildPhotoCycles': {
      const { image, options } = request.payload;
      const result = buildPhotoCycles(image, options);
      return { result, transfer: buffersOf([...result.idle.frames, ...result.walk.frames]) };
    }
    case 'detectGrid':
      return { result: detectGrid(request.payload.frames, request.payload.options), transfer: [] };
    case 'pixelize': {
      const result = pixelizeCharacter(request.payload.frames, request.payload.options);
      return { result, transfer: buffersOf(result.frames) };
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
