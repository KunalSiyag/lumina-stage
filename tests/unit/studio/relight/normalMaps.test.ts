import { describe, expect, it } from 'vitest';
import { normalCacheKey } from '../../../../src/studio/relight/normalMaps';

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
