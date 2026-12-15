import type { RgbaImage } from '../../shared/image/rgba';
import type { WorkerClient } from '../../shared/pipeline/workers';

export type NormalSource = 'painted' | 'fallback';

export interface NormalCacheIdentity {
  projectId: string;
  spriteId: string;
  source: NormalSource;
  flipGreen: boolean;
}

export function normalCacheKey({ projectId, spriteId, source, flipGreen }: NormalCacheIdentity): string {
  return [projectId, spriteId, source, flipGreen ? 'directx-y-' : 'opengl-y+'].join(':');
}

export async function convertPaintedNormal(
  client: WorkerClient,
  rawNormal: RgbaImage,
  sprite: RgbaImage,
  flipGreen: boolean,
): Promise<{ image: RgbaImage; hash: string }> {
  return client.call('convertNormals', { rawNormal, sprite, options: { flipGreen } });
}

export async function inflateSpriteNormal(
  client: WorkerClient,
  sprite: RgbaImage,
  flipGreen: boolean,
): Promise<{ image: RgbaImage; hash: string }> {
  return client.call('inflateNormals', { sprite, options: { flipGreen } });
}
