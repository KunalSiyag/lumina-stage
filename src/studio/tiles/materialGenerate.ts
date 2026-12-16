import { GeminiError, generate, getGeminiState } from '../../shared/gemini';
import { pngHeaderSize } from '../../shared/image/decode';
import type { RgbaImage } from '../../shared/image/rgba';
import { asGeminiError, failureFrom, localFailure, messageOf, type GenerationFailure } from '../sprite/failure';
import { useLedgerStore } from '../sprite/ledgerStore';
import { MAX_ANCHOR_PIXELS, bytesFromBase64 } from '../sprite/pipeline';
import { assembleTileMaterialRequest, type TileRequestSummary } from './materialRequest';
import { tilesPipeline, useTiles } from './tilesStore';

export type TileGenerationStatus = 'idle' | 'running' | 'succeeded' | 'failed';

/** What Google sent back when it could not enter the forge; kept so a paid image is never lost. */
export interface ReturnedMaterial {
  width: number;
  height: number;
  mimeType: string;
  bytes: Uint8Array<ArrayBuffer>;
}

export interface TileGenerationResult {
  width: number;
  height: number;
  hash: string;
  seamless: boolean;
  horizontalRatio: number;
  verticalRatio: number;
}

export interface TileGeneration {
  status: TileGenerationStatus;
  attempts: number;
  request: TileRequestSummary | null;
  failure: GenerationFailure | null;
  result: TileGenerationResult | null;
  returned: ReturnedMaterial | null;
  startedAt: number | null;
  finishedAt: number | null;
}

export function idleTileGeneration(): TileGeneration {
  return { status: 'idle', attempts: 0, request: null, failure: null, result: null, returned: null, startedAt: null, finishedAt: null };
}

/**
 * One user-pressed Generate for a seamless material: a single priced call through the shared
 * client, never retried. A usable answer is measured by the seam check, becomes the forge's
 * material and re-composes the autotile set locally; any failure leaves the sample, the composed
 * set and the painter exactly as they were.
 */
export async function generateMaterial(): Promise<void> {
  const store = useTiles;
  const { prompt, generation } = store.getState();
  if (generation.status === 'running' || getGeminiState().inFlight) return;

  const trimmed = prompt.trim();
  store.getState().setGeneration({
    status: 'running',
    attempts: generation.attempts + 1,
    request: null,
    failure: null,
    result: null,
    returned: null,
    startedAt: Date.now(),
    finishedAt: null,
  });
  const fail = (failure: GenerationFailure, returned: ReturnedMaterial | null = null) =>
    store.getState().setGeneration({ status: 'failed', failure, returned, finishedAt: Date.now() });

  if (trimmed === '') {
    fail(localFailure('Describe the material you want first, then press Generate. Nothing was sent to Google.'));
    return;
  }

  let assembled: ReturnType<typeof assembleTileMaterialRequest>;
  try {
    assembled = assembleTileMaterialRequest(trimmed);
  } catch (error) {
    fail(localFailure(`The request could not be prepared in this browser, so nothing was sent: ${messageOf(error)}`));
    return;
  }
  store.getState().setGeneration({ request: assembled.summary });

  try {
    const result = await generate(assembled.request);
    const first = result.images[0];
    if (!first) throw new GeminiError('no_image', 'Google answered without an image.', { code: 'no_image' });

    const png = bytesFromBase64(first.data);
    const returned = (width: number, height: number): ReturnedMaterial => ({
      width,
      height,
      mimeType: first.mimeType,
      bytes: png,
    });
    let image: RgbaImage;
    let hash: string;
    try {
      const copy = png.slice();
      const decoded = await tilesPipeline().call('decode', { bytes: copy }, [copy.buffer]);
      image = decoded.image;
      hash = decoded.hash;
    } catch (cause) {
      // The bytes were paid for the moment Google answered 200, so they must stay downloadable
      // even when this browser cannot decode them; the header size is the dimension they declare.
      const header = pngHeaderSize(png);
      fail(
        failureFrom(
          new GeminiError('no_image', `Google returned an image this browser could not read: ${messageOf(cause)} Nothing was adopted; you can download what came back.`, { code: 'no_image', cause }),
        ),
        returned(header?.width ?? 0, header?.height ?? 0),
      );
      return;
    }
    if (image.width * image.height > MAX_ANCHOR_PIXELS) {
      fail(
        localFailure(`Google returned a ${image.width} x ${image.height} image, larger than this forge reads (4096 x 4096). Nothing was adopted.`),
        returned(image.width, image.height),
      );
      return;
    }
    const { tileSize } = store.getState();
    if (image.width % tileSize !== 0 || image.height % tileSize !== 0) {
      fail(
        localFailure(
          `Google returned a ${image.width} x ${image.height} material, which does not divide into ${tileSize}px tiles. Nothing was adopted; you can download what came back.`,
        ),
        returned(image.width, image.height),
      );
      return;
    }

    const seam = await tilesPipeline().call('seamCheck', { image });
    await store.getState().adoptGeneratedMaterial(image, hash, trimmed);
    store.getState().setGeneration({
      status: 'succeeded',
      failure: null,
      finishedAt: Date.now(),
      result: {
        width: image.width,
        height: image.height,
        hash,
        seamless: seam.seamless,
        horizontalRatio: seam.horizontal.ratio,
        verticalRatio: seam.vertical.ratio,
      },
    });
  } catch (error) {
    fail(failureFrom(asGeminiError(error)));
  } finally {
    void useLedgerStore.getState().refresh();
  }
}
