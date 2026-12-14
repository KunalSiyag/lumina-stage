import { buildRepairRequest, estimateCostUsd, type GeminiRequest } from '../../shared/gemini';
import type { Box, RgbaImage } from '../../shared/image/rgba';
import type { BinaryMaskInspection } from '../../shared/pipeline/repair';
import type { WorkerClient } from '../../shared/pipeline/workers';
import { base64FromBytes, pipelineClient } from './pipeline';
import { useRepairFlow, type RepairRequestSummary } from './repairFlow';
import { useSprite } from './spriteStore';
import { sliceView } from './stripSlicing';

export const REPAIR_IMAGE_SIZE = '2K' as const;

export interface RepairRequestInput {
  prompt: string;
  strip: { assetId: string; image: RgbaImage; hash: string };
  cellIndex: number;
  box: Box;
  anchor?: { image: RgbaImage; hash: string } | null;
  client?: WorkerClient;
}

export interface AssembledRepairRequest {
  request: GeminiRequest;
  mask: RgbaImage;
  maskPngBytes: Uint8Array<ArrayBuffer>;
  maskHash: string;
  maskInspection: BinaryMaskInspection;
  summary: RepairRequestSummary;
}

/**
 * Builds the hard single-cell binary PNG mask and the lossless base strip PNG in the pipeline worker,
 * then assembles the real Nano Banana 3 masked-repair request with transparent PNG output.
 * Nothing is sent here, and the strip's pixels are never mutated.
 */
export async function assembleRepairRequest({
  prompt,
  strip,
  cellIndex,
  box,
  anchor = null,
  client = pipelineClient(),
}: RepairRequestInput): Promise<AssembledRepairRequest> {
  const [builtMask, stripPng, anchorPng] = await Promise.all([
    client.call('buildCellMask', { width: strip.image.width, height: strip.image.height, box }),
    client.call('encodePng', { image: strip.image }),
    anchor ? client.call('encodePng', { image: anchor.image }) : Promise.resolve(null),
  ]);

  if (!builtMask.inspection.isBinary || !builtMask.inspection.isExactRectangle) {
    throw new Error('The generated cell mask was not a pure binary rectangle.');
  }

  const request = buildRepairRequest({
    prompt,
    strip: { mimeType: 'image/png', data: base64FromBytes(stripPng.bytes) },
    mask: { mimeType: 'image/png', data: base64FromBytes(builtMask.pngBytes) },
    anchor: anchorPng ? { mimeType: 'image/png', data: base64FromBytes(anchorPng.bytes) } : undefined,
    imageSize: REPAIR_IMAGE_SIZE,
    transparent: true,
  });

  const { response_format: format, generation_config: config } = request.body;
  const summary: RepairRequestSummary = {
    prompt,
    stripAssetId: strip.assetId,
    stripHash: strip.hash,
    stripWidth: strip.image.width,
    stripHeight: strip.image.height,
    cellIndex,
    box: { ...box },
    maskHash: builtMask.hash,
    maskInspection: builtMask.inspection,
    includeAnchor: anchor !== null,
    anchorHash: anchor?.hash ?? null,
    imageSize: format.image_size,
    background: format.background ?? null,
    mimeType: format.mime_type,
    thinkingLevel: config.thinking_level,
    referenceCount: request.referenceCount,
    estimatedCostUsd: estimateCostUsd({ imageSize: request.imageSize, referenceCount: request.referenceCount }),
  };

  return {
    request,
    mask: builtMask.mask,
    maskPngBytes: builtMask.pngBytes,
    maskHash: builtMask.hash,
    maskInspection: builtMask.inspection,
    summary,
  };
}

let maskRequestSeq = 0;

/** Builds and caches the live hard binary mask preview for the selected cell; drops stale out-of-order results. */
export async function previewCellMask(stripAssetId: string, cellIndex: number): Promise<void> {
  const strip = useSprite.getState().strips.find((entry) => entry.assetId === stripAssetId);
  const view = sliceView(stripAssetId);
  const box = view?.result?.boxes[cellIndex] ?? null;
  if (!strip || !box) {
    useRepairFlow.setState({ maskPreview: null });
    return;
  }

  const current = useRepairFlow.getState().maskPreview;
  if (
    current &&
    current.stripAssetId === stripAssetId &&
    current.stripHash === strip.hash &&
    current.cellIndex === cellIndex &&
    current.box.x === box.x &&
    current.box.y === box.y &&
    current.box.w === box.w &&
    current.box.h === box.h
  ) {
    return;
  }

  const seq = ++maskRequestSeq;
  try {
    const built = await pipelineClient().call('buildCellMask', {
      width: strip.image.width,
      height: strip.image.height,
      box,
    });
    if (seq !== maskRequestSeq) return;
    const latestFlow = useRepairFlow.getState();
    const latestStrip = useSprite.getState().strips.find((entry) => entry.assetId === stripAssetId);
    if (
      latestFlow.selectedStripId !== stripAssetId ||
      latestFlow.selectedCellIndex !== cellIndex ||
      !latestStrip ||
      latestStrip.hash !== strip.hash
    ) {
      return;
    }
    useRepairFlow.setState({
      maskPreview: {
        stripAssetId,
        stripHash: strip.hash,
        cellIndex,
        box: { ...box },
        image: built.mask,
        hash: built.hash,
        inspection: built.inspection,
      },
    });
  } catch (error) {
    if (seq !== maskRequestSeq) return;
    useRepairFlow.setState({
      maskPreview: null,
      localError: error instanceof Error ? error.message : String(error),
    });
  }
}
