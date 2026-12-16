import {
  GeminiError,
  buildNormalMapRequest,
  estimateCostUsd,
  generate,
  getGeminiState,
  type GeminiRequest,
  type GeneratedImage,
  type NormalMapImageSize,
} from '../../shared/gemini';
import { rgbaHash } from '../../shared/image/hash';
import type { RgbaImage } from '../../shared/image/rgba';
import type { WorkerClient } from '../../shared/pipeline/workers';
import { asGeminiError, failureFrom, localFailure, messageOf } from '../sprite/failure';
import { useLedgerStore } from '../sprite/ledgerStore';
import { MAX_ANCHOR_PIXELS, base64FromBytes, bytesFromBase64, pipelineClient } from '../sprite/pipeline';
import { useRelight, type NormalGenerationTarget, type RelightSpriteKind } from './relightStore';

export type NormalSpriteKind = RelightSpriteKind;

/** Size policy: 1K for a single sprite or frame, 2K for a strip (the strip itself was made at 2K). */
export const NORMAL_IMAGE_SIZE: Record<NormalSpriteKind, NormalMapImageSize> = { anchor: '1K', strip: '2K', frame: '1K' };
/** Only the selected source image goes out. */
export const NORMAL_REFERENCE_COUNT = 1;

export function normalRequestCostUsd(kind: NormalSpriteKind): number {
  return estimateCostUsd({ imageSize: NORMAL_IMAGE_SIZE[kind], referenceCount: NORMAL_REFERENCE_COUNT });
}

export interface NormalSourceSprite {
  key: string;
  label: string;
  kind: NormalSpriteKind;
  image: RgbaImage;
}

/** What a normal-map request carries, for the page and the automation surface to show. */
export interface NormalRequestSummary {
  operation: 'normal';
  spriteKey: string;
  label: string;
  kind: NormalSpriteKind;
  sourceWidth: number;
  sourceHeight: number;
  sourceHash: string;
  imageSize: NormalMapImageSize;
  aspectRatio: null;
  background: string | null;
  mimeType: string;
  thinkingLevel: string;
  referenceCount: number;
  estimatedCostUsd: number;
}

/** Encodes the selected sprite losslessly in the worker and builds its request. Nothing is sent here. */
export async function assembleNormalRequest(
  sprite: NormalSourceSprite,
  client: WorkerClient = pipelineClient(),
): Promise<{ request: GeminiRequest; summary: NormalRequestSummary }> {
  const [png, sourceHash] = await Promise.all([client.call('encodePng', { image: sprite.image }), rgbaHash(sprite.image)]);
  const imageSize = NORMAL_IMAGE_SIZE[sprite.kind];
  const request = buildNormalMapRequest({
    source: { mimeType: 'image/png', data: base64FromBytes(png.bytes) },
    imageSize,
    multiFrame: sprite.kind === 'strip',
  });
  const { response_format: format, generation_config: config } = request.body;
  return {
    request,
    summary: {
      operation: 'normal',
      spriteKey: sprite.key,
      label: sprite.label,
      kind: sprite.kind,
      sourceWidth: sprite.image.width,
      sourceHeight: sprite.image.height,
      sourceHash,
      imageSize,
      aspectRatio: null,
      background: format.background ?? null,
      mimeType: format.mime_type,
      thinkingLevel: config.thinking_level,
      referenceCount: request.referenceCount,
      estimatedCostUsd: estimateCostUsd({ imageSize, referenceCount: request.referenceCount }),
    },
  };
}

/** Decodes one returned image in the worker to exact RGBA, at whatever size Google chose. */
export async function ingestGeneratedNormal(
  client: WorkerClient,
  image: GeneratedImage,
): Promise<{ image: RgbaImage; hash: string }> {
  const bytes = bytesFromBase64(image.data);
  const decoded = await client.call('decode', { bytes }, [bytes.buffer]);
  if (decoded.image.width * decoded.image.height > MAX_ANCHOR_PIXELS) {
    throw new RangeError(`The returned map is ${decoded.image.width} x ${decoded.image.height}, larger than 4096 x 4096.`);
  }
  return decoded;
}

/**
 * One user-pressed Generate for one sprite: a single priced call through the shared client, never retried.
 * Resolves with the decoded map on success; on any failure it records an honest state and resolves null,
 * leaving every map and selection as it was. Applying the map is the caller's decision, because the
 * selection may have moved on while Google was working.
 */
export async function requestNormalMap(
  target: NormalGenerationTarget,
  image: RgbaImage,
  client: WorkerClient = pipelineClient(),
): Promise<{ image: RgbaImage; hash: string } | null> {
  const store = useRelight.getState();
  if (store.generation.status === 'running' || getGeminiState().inFlight) return null;
  store.setGeneration({
    status: 'running',
    attempts: store.generation.attempts + 1,
    target,
    request: null,
    failure: null,
    notice: null,
    result: null,
  });
  const fail = (failure: ReturnType<typeof failureFrom>) => useRelight.getState().setGeneration({ status: 'failed', failure });

  let assembled;
  try {
    assembled = await assembleNormalRequest({ key: target.spriteKey, label: target.label, kind: target.kind, image }, client);
  } catch (error) {
    fail(localFailure(`The request could not be prepared in this browser, so nothing was sent: ${messageOf(error)}`));
    return null;
  }
  useRelight.getState().setGeneration({ request: assembled.summary });

  try {
    const result = await generate(assembled.request, { projectId: target.projectId });
    const first = result.images[0];
    if (!first) throw new GeminiError('no_image', 'Google answered without an image.', { code: 'no_image' });
    let decoded;
    try {
      decoded = await ingestGeneratedNormal(client, first);
    } catch (cause) {
      throw new GeminiError('no_image', `Google returned an image this browser could not read: ${messageOf(cause)}`, {
        code: 'no_image',
        cause,
      });
    }
    useRelight.getState().setGeneration({
      result: { width: decoded.image.width, height: decoded.image.height, hash: decoded.hash },
    });
    return decoded;
  } catch (error) {
    fail(failureFrom(asGeminiError(error)));
    return null;
  } finally {
    void useLedgerStore.getState().refresh();
  }
}
