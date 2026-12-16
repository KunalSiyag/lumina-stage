import { buildTileMaterialRequest, estimateCostUsd, type GeminiRequest } from '../../shared/gemini';

/** A material is a single square texture, so it follows the 1K default of the size policy. */
export const TILE_IMAGE_SIZE = '1K';
export const TILE_ASPECT_RATIO = '1:1';
/** No reference images: the material is described in words only. */
export const TILE_REFERENCE_COUNT = 0;

/** Prefilled so the priced action is usable the moment the page opens. */
export const DEFAULT_MATERIAL_PROMPT = 'damp forest moss creeping over broken flagstones';

export function tileRequestCostUsd(): number {
  return estimateCostUsd({ imageSize: TILE_IMAGE_SIZE, referenceCount: TILE_REFERENCE_COUNT });
}

/** What a material request carries, for the page and the automation surface. No pixels, no key. */
export interface TileRequestSummary {
  operation: 'tile';
  prompt: string;
  imageSize: string;
  aspectRatio: string;
  background: string;
  mimeType: string;
  thinkingLevel: string;
  referenceCount: number;
  estimatedCostUsd: number;
}

/**
 * Builds the one-call seamless-material request. Nothing is sent here and no images are attached;
 * the autotile sheet itself is always composed locally from what comes back.
 */
export function assembleTileMaterialRequest(prompt: string): { request: GeminiRequest; summary: TileRequestSummary } {
  const request = buildTileMaterialRequest({ prompt });
  const { response_format: format, generation_config: config } = request.body;
  return {
    request,
    summary: {
      operation: 'tile',
      prompt: prompt.trim(),
      imageSize: format.image_size,
      aspectRatio: format.aspect_ratio ?? '',
      background: format.background ?? '',
      mimeType: format.mime_type,
      thinkingLevel: config.thinking_level,
      referenceCount: request.referenceCount,
      estimatedCostUsd: estimateCostUsd({ imageSize: request.imageSize, referenceCount: request.referenceCount }),
    },
  };
}
