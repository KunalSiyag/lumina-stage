import { assertImage, type RgbaImage } from '../image/rgba';

/** A material counts as seamless only when both axes score at most this ratio. */
export const SEAM_RATIO_LIMIT = 1.3;

export interface SeamAxis {
  /** Mean absolute difference between the two opposite outer edges, RGB channels only. */
  seam: number;
  /** Mean absolute difference between neighbouring interior columns (or rows), RGB channels only. */
  base: number;
  ratio: number;
  pass: boolean;
}

export interface SeamReport {
  horizontal: SeamAxis;
  vertical: SeamAxis;
  seamless: boolean;
}

/** A flat interior (base 0) wraps when the seam is also 0 and is infinitely broken otherwise. */
export function seamRatio(seam: number, base: number): number {
  if (base === 0) return seam === 0 ? 0 : Infinity;
  return seam / base;
}

function judge(seam: number, base: number): SeamAxis {
  const ratio = seamRatio(seam, base);
  return { seam, base, ratio, pass: ratio <= SEAM_RATIO_LIMIT };
}

/**
 * Edge continuity of one opaque texture, per axis: the opposite-edge seam difference divided by
 * the interior-difference base of the same axis. The axes are judged independently, so a broken
 * wrap on one axis cannot hide behind the other.
 */
export function measureSeams(image: RgbaImage): SeamReport {
  assertImage(image);
  const { width, height, data } = image;
  if (width < 2 || height < 2) {
    throw new RangeError(`Seam measurement needs at least a 2x2 image, got ${width}x${height}.`);
  }
  let seamH = 0;
  let baseH = 0;
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    for (let c = 0; c < 3; c += 1) {
      seamH += Math.abs(data[row * 4 + c]! - data[(row + width - 1) * 4 + c]!);
    }
    for (let x = 0; x + 1 < width; x += 1) {
      const i = (row + x) * 4;
      for (let c = 0; c < 3; c += 1) baseH += Math.abs(data[i + 4 + c]! - data[i + c]!);
    }
  }
  let seamV = 0;
  let baseV = 0;
  for (let x = 0; x < width; x += 1) {
    for (let y = 0; y < height; y += 1) {
      const i = (y * width + x) * 4;
      if (y === 0) {
        const bottom = ((height - 1) * width + x) * 4;
        for (let c = 0; c < 3; c += 1) seamV += Math.abs(data[i + c]! - data[bottom + c]!);
      }
      if (y + 1 < height) {
        for (let c = 0; c < 3; c += 1) baseV += Math.abs(data[i + width * 4 + c]! - data[i + c]!);
      }
    }
  }
  const horizontal = judge(seamH / (3 * height), baseH / (3 * height * (width - 1)));
  const vertical = judge(seamV / (3 * width), baseV / (3 * width * (height - 1)));
  return { horizontal, vertical, seamless: horizontal.pass && vertical.pass };
}

export interface PairSeam {
  axis: 'horizontal' | 'vertical';
  /** Columns (rows) of each tile that form the base: k = max(2, T/4). */
  k: number;
  seam: number;
  base: number;
  ratio: number;
  pass: boolean;
}

/**
 * Seam ratio of two equal tiles that touch along one axis: the mean difference between the two
 * touching edge strips divided by the mean adjacent-column (row) difference inside the last/first
 * k strips of the left (top) and right (bottom) tile.
 */
export function pairSeamRatio(a: RgbaImage, b: RgbaImage, axis: 'horizontal' | 'vertical'): PairSeam {
  assertImage(a);
  assertImage(b);
  if (a.width !== b.width || a.height !== b.height) {
    throw new RangeError(`Both tiles must be the same size, got ${a.width}x${a.height} and ${b.width}x${b.height}.`);
  }
  const along = axis === 'horizontal' ? a.width : a.height;
  const across = axis === 'horizontal' ? a.height : a.width;
  if (along < 2) {
    throw new RangeError(`A pair needs at least two strips along the ${axis} axis, got ${along}.`);
  }
  const k = Math.min(along, Math.max(2, Math.floor(along / 4)));
  const px = (image: RgbaImage, x: number, y: number, c: number) => image.data[(y * image.width + x) * 4 + c]!;
  // With s the strip index along the axis and i the position across it, both axes reduce to the
  // same one-dimensional walk; horizontal walks columns per row, vertical walks rows per column.
  const at = (image: RgbaImage, s: number, i: number, c: number) =>
    axis === 'horizontal' ? px(image, s, i, c) : px(image, i, s, c);
  let seam = 0;
  let base = 0;
  for (let i = 0; i < across; i += 1) {
    for (let c = 0; c < 3; c += 1) seam += Math.abs(at(a, along - 1, i, c) - at(b, 0, i, c));
    for (let s = along - k; s + 1 < along; s += 1) {
      for (let c = 0; c < 3; c += 1) base += Math.abs(at(a, s + 1, i, c) - at(a, s, i, c));
    }
    for (let s = 0; s + 1 < k; s += 1) {
      for (let c = 0; c < 3; c += 1) base += Math.abs(at(b, s + 1, i, c) - at(b, s, i, c));
    }
  }
  const seamMean = seam / (3 * across);
  const baseMean = base / (3 * across * 2 * (k - 1));
  const ratio = seamRatio(seamMean, baseMean);
  return { axis, k, seam: seamMean, base: baseMean, ratio, pass: ratio <= SEAM_RATIO_LIMIT };
}
