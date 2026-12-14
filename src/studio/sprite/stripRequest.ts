import { estimateCostUsd, buildStripRequest, type GeminiRequest } from '../../shared/gemini';
import { rgbaHash } from '../../shared/image/hash';
import type { RgbaImage } from '../../shared/image/rgba';
import type { LayoutGuide } from '../../shared/pipeline/guide';
import type { WorkerClient } from '../../shared/pipeline/workers';
import { base64FromBytes, pipelineClient } from './pipeline';
import { useStripFlow, type StripRequestSummary } from './stripFlow';

/** What a strip request costs and carries, for the page to show before anything is sent. */
export const STRIP_IMAGE_SIZE = '2K';
/** The approved anchor and the layout guide. */
export const STRIP_REFERENCE_COUNT = 2;

/** Draws the guide for the chosen frame count so the page can show it; a late answer for an old count is dropped. */
export async function previewGuide(frameCount: number): Promise<void> {
  const guide = await pipelineClient().call('layoutGuide', { frameCount });
  const hash = await rgbaHash(guide.image);
  if (useStripFlow.getState().frameCount === frameCount) useStripFlow.setState({ guide: { guide, hash } });
}

export interface StripRequestInput {
  prompt: string;
  frameCount: number;
  /** The approved anchor, sent as it is: its RGBA goes into the request byte for byte. */
  anchor: { image: RgbaImage; hash: string };
  client?: WorkerClient;
}

export interface AssembledStripRequest {
  request: GeminiRequest;
  guide: LayoutGuide;
  summary: StripRequestSummary;
}

/**
 * Builds the strip request from the approved anchor and a freshly drawn layout guide, both encoded as
 * lossless PNG in the worker. Nothing is sent here, and the anchor's pixels are copied, never moved.
 */
export async function assembleStripRequest({ prompt, frameCount, anchor, client = pipelineClient() }: StripRequestInput): Promise<AssembledStripRequest> {
  const guide = await client.call('layoutGuide', { frameCount });
  const [anchorPng, guidePng, guideHash] = await Promise.all([
    client.call('encodePng', { image: anchor.image }),
    client.call('encodePng', { image: guide.image }),
    rgbaHash(guide.image),
  ]);
  const request = buildStripRequest({
    prompt,
    frameCount,
    anchor: { mimeType: 'image/png', data: base64FromBytes(anchorPng.bytes) },
    layoutGuide: { mimeType: 'image/png', data: base64FromBytes(guidePng.bytes) },
  });
  const { response_format: format, generation_config: config } = request.body;
  const summary: StripRequestSummary = {
    prompt,
    frameCount,
    imageSize: format.image_size,
    aspectRatio: format.aspect_ratio ?? '',
    background: format.background ?? null,
    mimeType: format.mime_type,
    thinkingLevel: config.thinking_level,
    referenceCount: request.referenceCount,
    estimatedCostUsd: estimateCostUsd({ imageSize: request.imageSize, referenceCount: request.referenceCount }),
    anchorHash: anchor.hash,
    anchorWidth: anchor.image.width,
    anchorHeight: anchor.image.height,
    guideHash,
    guide: {
      width: guide.image.width,
      height: guide.image.height,
      cells: guide.cells.map((cell) => ({ x: cell.x, w: cell.w })),
      groundY: guide.groundY,
      groundWidth: guide.groundWidth,
    },
  };
  return { request, guide, summary };
}
