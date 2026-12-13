import type { ImageSize } from './types';

/** USD per generated image, from the Nano Banana 3 price list. */
export const IMAGE_PRICE_USD: Record<ImageSize, number> = {
  '1K': 0.0336,
  '2K': 0.0504,
  '4K': 0.113,
  '8K': 0.3402,
};

/** Approximate USD per reference image sent with a request. */
export const REFERENCE_IMAGE_PRICE_USD = 0.0017;

export interface CostInput {
  imageSize: ImageSize;
  referenceCount: number;
  /** Images the response carries; each one is billed. Defaults to 1 (the estimate before a call). */
  imageCount?: number;
}

const roundUsd = (value: number): number => Math.round(value * 1e6) / 1e6;

/** Thinking tokens are billed upstream but unpriced here; the ledger shows them as information only. */
export function estimateCostUsd({ imageSize, referenceCount, imageCount = 1 }: CostInput): number {
  return roundUsd(IMAGE_PRICE_USD[imageSize] * imageCount + REFERENCE_IMAGE_PRICE_USD * referenceCount);
}

export function formatUsd(amount: number): string {
  return `$${amount.toFixed(4)}`;
}
