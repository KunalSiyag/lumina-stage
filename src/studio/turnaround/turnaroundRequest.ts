import { buildTurnaroundRequest, estimateCostUsd, type GeminiRequest } from '../../shared/gemini';
import { rgbaHash } from '../../shared/image/hash';
import type { RgbaImage } from '../../shared/image/rgba';
import type { WorkerClient } from '../../shared/pipeline/workers';
import { base64FromBytes } from '../sprite/pipeline';
import { TURNAROUND_DIRECTIONS } from './directions';

/** A turnaround is one 8:1 sheet of eight figures, so it follows the strip size policy. */
export const TURNAROUND_IMAGE_SIZE = '2K';
/** The approved reference and the eight-cell layout guide. */
export const TURNAROUND_REFERENCE_COUNT = 2;
export const TURNAROUND_ASPECT_RATIO = '8:1';

export function turnaroundRequestCostUsd(): number {
  return estimateCostUsd({ imageSize: TURNAROUND_IMAGE_SIZE, referenceCount: TURNAROUND_REFERENCE_COUNT });
}

/** What a turnaround request carries, for the page and the automation surface. No pixels, no key. */
export interface TurnaroundRequestSummary {
  operation: 'turnaround';
  /** Left-to-right order the sheet is asked for. */
  directions: string[];
  prompt: string;
  imageSize: string;
  aspectRatio: string;
  background: string | null;
  mimeType: string;
  thinkingLevel: string;
  referenceCount: number;
  estimatedCostUsd: number;
  referenceHash: string;
  referenceWidth: number;
  referenceHeight: number;
  guideHash: string;
  guide: { width: number; height: number; cells: number; groundY: number };
}

export interface TurnaroundRequestInput {
  /** The approved reference image, sent byte for byte as a lossless PNG. */
  reference: { image: RgbaImage; hash: string };
  prompt: string;
  client: WorkerClient;
}

/**
 * Encodes the reference and a freshly drawn eight-cell layout guide in the worker and builds the request that asks
 * for the eight views in viewer order. Nothing is sent here.
 */
export async function assembleTurnaroundRequest({
  reference,
  prompt,
  client,
}: TurnaroundRequestInput): Promise<{ request: GeminiRequest; summary: TurnaroundRequestSummary }> {
  const guide = await client.call('layoutGuide', { frameCount: TURNAROUND_DIRECTIONS.length });
  const [referencePng, guidePng, guideHash] = await Promise.all([
    client.call('encodePng', { image: reference.image }),
    client.call('encodePng', { image: guide.image }),
    rgbaHash(guide.image),
  ]);
  const request = buildTurnaroundRequest({
    reference: { mimeType: 'image/png', data: base64FromBytes(referencePng.bytes) },
    layoutGuide: { mimeType: 'image/png', data: base64FromBytes(guidePng.bytes) },
    directions: TURNAROUND_DIRECTIONS,
    prompt,
  });
  const { response_format: format, generation_config: config } = request.body;
  return {
    request,
    summary: {
      operation: 'turnaround',
      directions: [...TURNAROUND_DIRECTIONS],
      prompt: prompt.trim(),
      imageSize: format.image_size,
      aspectRatio: format.aspect_ratio ?? '',
      background: format.background ?? null,
      mimeType: format.mime_type,
      thinkingLevel: config.thinking_level,
      referenceCount: request.referenceCount,
      estimatedCostUsd: estimateCostUsd({ imageSize: request.imageSize, referenceCount: request.referenceCount }),
      referenceHash: reference.hash,
      referenceWidth: reference.image.width,
      referenceHeight: reference.image.height,
      guideHash,
      guide: { width: guide.image.width, height: guide.image.height, cells: guide.cells.length, groundY: guide.groundY },
    },
  };
}
