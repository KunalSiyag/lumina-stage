import { describe, expect, it } from 'vitest';
import { createImage } from '../../../../src/shared/image/rgba';
import { normalCacheKey, PaintedNormals } from '../../../../src/studio/relight/normalMaps';

describe('relight normal map identity', () => {
  it('keeps NB3 and fallback maps independent per sprite, strip, and green convention', () => {
    const anchor = normalCacheKey({ projectId: 'p1', spriteId: 'anchor', source: 'painted', flipGreen: false });
    const strip = normalCacheKey({ projectId: 'p1', spriteId: 'strip-walk', source: 'painted', flipGreen: false });
    const flipped = normalCacheKey({ projectId: 'p1', spriteId: 'anchor', source: 'painted', flipGreen: true });
    const fallback = normalCacheKey({ projectId: 'p1', spriteId: 'anchor', source: 'fallback', flipGreen: false });
    expect(new Set([anchor, strip, flipped, fallback]).size).toBe(4);
    expect(anchor).toBe(normalCacheKey({ projectId: 'p1', spriteId: 'anchor', source: 'painted', flipGreen: false }));
  });
});

describe('PaintedNormals', () => {
  const anchor = { projectId: 'p1', spriteId: 'anchor' };
  const strip = { projectId: 'p1', spriteId: 'strip-walk' };

  it('fills the sample map only while the sprite has none, without counting it as a replacement', () => {
    const store = new PaintedNormals();
    const sample = createImage(2, 2);
    const upload = createImage(2, 2);
    expect(store.fillSample(anchor, sample)).toBe(true);
    expect(store.get(anchor)).toEqual({ image: sample, origin: 'sample' });
    expect(store.version(anchor)).toBe(0);

    store.replace(anchor, { image: upload, origin: 'upload' }, new Map());
    expect(store.fillSample(anchor, sample)).toBe(false);
    expect(store.get(anchor)).toEqual({ image: upload, origin: 'upload' });
  });

  it('a replacement bumps only its own sprite and evicts both painted conventions of that sprite only', () => {
    const store = new PaintedNormals();
    const cache = new Map<string, string>();
    const keys = (spriteId: string) =>
      (['painted', 'fallback'] as const).flatMap((source) =>
        [false, true].map((flipGreen) => normalCacheKey({ projectId: 'p1', spriteId, source, flipGreen })),
      );
    for (const key of [...keys('anchor'), ...keys('strip-walk')]) cache.set(key, key);

    store.replace(strip, { image: createImage(2, 2), origin: 'generated' }, cache);

    expect(store.version(strip)).toBe(1);
    expect(store.version(anchor)).toBe(0);
    expect(store.get(strip)?.origin).toBe('generated');
    expect([...cache.keys()].sort()).toEqual(
      [
        ...keys('anchor'),
        normalCacheKey({ projectId: 'p1', spriteId: 'strip-walk', source: 'fallback', flipGreen: false }),
        normalCacheKey({ projectId: 'p1', spriteId: 'strip-walk', source: 'fallback', flipGreen: true }),
      ].sort(),
    );

    store.clear();
    expect(store.get(strip)).toBeUndefined();
    expect(store.version(strip)).toBe(0);
  });
});
