import type { RgbaImage } from '../../shared/image/rgba';
import type { WorkerClient } from '../../shared/pipeline/workers';

export type NormalSource = 'painted' | 'fallback';

/** Where a sprite's painted (NB3-style) map came from. */
export type NormalOrigin = 'sample' | 'upload' | 'generated';

export interface NormalCacheIdentity {
  projectId: string;
  spriteId: string;
  source: NormalSource;
  flipGreen: boolean;
}

export interface SpriteRef {
  projectId: string;
  spriteId: string;
}

export interface RawNormalEntry {
  image: RgbaImage;
  origin: NormalOrigin;
}

export function normalCacheKey({ projectId, spriteId, source, flipGreen }: NormalCacheIdentity): string {
  return [projectId, spriteId, source, flipGreen ? 'directx-y-' : 'opengl-y+'].join(':');
}

function refKey({ projectId, spriteId }: SpriteRef): string {
  return `${projectId}:${spriteId}`;
}

/**
 * The painted maps held for each sprite, before conversion. Every replacement (upload or generation) bumps
 * that sprite's version, so work started before the replacement can tell that it is stale.
 */
export class PaintedNormals {
  private readonly entries = new Map<string, RawNormalEntry>();
  private readonly versions = new Map<string, number>();

  get(ref: SpriteRef): RawNormalEntry | undefined {
    return this.entries.get(refKey(ref));
  }

  version(ref: SpriteRef): number {
    return this.versions.get(refKey(ref)) ?? 0;
  }

  /** The bundled sample map is a default, not a replacement: it never displaces a map the user brought. */
  fillSample(ref: SpriteRef, image: RgbaImage): boolean {
    const key = refKey(ref);
    if (this.entries.has(key)) return false;
    this.entries.set(key, { image, origin: 'sample' });
    return true;
  }

  /** Stores a new map for one sprite and evicts both of its converted painted variants from `cache`. */
  replace(ref: SpriteRef, entry: RawNormalEntry, cache: Map<string, unknown>): void {
    const key = refKey(ref);
    this.entries.set(key, entry);
    this.versions.set(key, this.version(ref) + 1);
    for (const flipGreen of [false, true]) {
      cache.delete(normalCacheKey({ ...ref, source: 'painted', flipGreen }));
    }
  }

  clear(): void {
    this.entries.clear();
    this.versions.clear();
  }
}

/**
 * A painted map of another size (a generated 1K/2K image, or an import made for a different resolution) is
 * resampled over the whole frame to the sprite's size in the worker before conversion.
 */
export async function convertPaintedNormal(
  client: WorkerClient,
  rawNormal: RgbaImage,
  sprite: RgbaImage,
  flipGreen: boolean,
): Promise<{ image: RgbaImage; hash: string }> {
  return client.call('convertNormals', { rawNormal, sprite, options: { flipGreen, allowResize: true } });
}

export async function inflateSpriteNormal(
  client: WorkerClient,
  sprite: RgbaImage,
  flipGreen: boolean,
): Promise<{ image: RgbaImage; hash: string }> {
  return client.call('inflateNormals', { sprite, options: { flipGreen } });
}
