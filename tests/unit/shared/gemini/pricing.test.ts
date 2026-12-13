import { describe, expect, it } from 'vitest';
import { IMAGE_PRICE_USD, estimateCostUsd, formatUsd } from '../../../../src/shared/gemini/pricing';

describe('pricing', () => {
  it('lists the Nano Banana 3 price per image size', () => {
    expect(IMAGE_PRICE_USD).toEqual({ '1K': 0.0336, '2K': 0.0504, '4K': 0.113, '8K': 0.3402 });
  });

  it('adds about 0.0017 per reference image without floating-point noise', () => {
    expect(estimateCostUsd({ imageSize: '1K', referenceCount: 0 })).toBe(0.0336);
    expect(estimateCostUsd({ imageSize: '2K', referenceCount: 2 })).toBe(0.0538);
  });

  it('bills every returned image', () => {
    expect(estimateCostUsd({ imageSize: '1K', referenceCount: 1, imageCount: 3 })).toBe(0.1025);
    expect(estimateCostUsd({ imageSize: '1K', referenceCount: 1, imageCount: 0 })).toBe(0.0017);
  });

  it('formats dollars with four decimals', () => {
    expect(formatUsd(0.0336)).toBe('$0.0336');
    expect(formatUsd(0)).toBe('$0.0000');
  });
});
