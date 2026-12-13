import { assertImage, cloneImage, createImage, type RgbaImage } from './rgba';

interface Axis {
  /** First source index for each output index. */
  start: Int32Array;
  /** Number of taps for each output index. */
  count: Int32Array;
  /** Normalised weights, `stride` slots per output index. */
  weights: Float32Array;
  stride: number;
}

/** Triangle filter whose width grows when shrinking, so it also averages (area-like) on downscale. */
function axisCoefficients(inSize: number, outSize: number): Axis {
  const ratio = inSize / outSize;
  const filterScale = Math.max(ratio, 1);
  const stride = Math.ceil(filterScale) * 2 + 1;
  const start = new Int32Array(outSize);
  const count = new Int32Array(outSize);
  const weights = new Float32Array(outSize * stride);
  for (let o = 0; o < outSize; o += 1) {
    const center = (o + 0.5) * ratio;
    const lo = Math.max(0, Math.floor(center - filterScale + 0.5));
    const hi = Math.min(inSize, Math.floor(center + filterScale + 0.5));
    let total = 0;
    for (let i = lo; i < hi; i += 1) {
      const w = Math.max(0, 1 - Math.abs((i + 0.5 - center) / filterScale));
      weights[o * stride + (i - lo)] = w;
      total += w;
    }
    // Every output pixel overlaps at least the nearest source pixel; the guard keeps the maths finite regardless.
    const norm = total > 0 ? 1 / total : 0;
    for (let i = lo; i < hi; i += 1) weights[o * stride + (i - lo)]! *= norm;
    start[o] = lo;
    count[o] = hi - lo;
  }
  return { start, count, weights, stride };
}

/**
 * Deterministic resample in premultiplied space, so the colour hidden under transparent pixels never
 * bleeds into edges. Edge pixels are clamped. The same size returns an exact copy.
 */
export function resizeRgba(image: RgbaImage, width: number, height: number): RgbaImage {
  assertImage(image);
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new RangeError(`Target size must be positive integers, got ${width}x${height}.`);
  }
  if (width === image.width && height === image.height) return cloneImage(image);

  const { width: sw, height: sh, data } = image;
  const premult = new Float32Array(sw * sh * 4);
  for (let i = 0; i < sw * sh; i += 1) {
    const a = data[i * 4 + 3]!;
    const k = a / 255;
    premult[i * 4] = data[i * 4]! * k;
    premult[i * 4 + 1] = data[i * 4 + 1]! * k;
    premult[i * 4 + 2] = data[i * 4 + 2]! * k;
    premult[i * 4 + 3] = a;
  }

  const xAxis = axisCoefficients(sw, width);
  const horizontal = new Float32Array(width * sh * 4);
  for (let y = 0; y < sh; y += 1) {
    for (let ox = 0; ox < width; ox += 1) {
      const lo = xAxis.start[ox]!;
      const n = xAxis.count[ox]!;
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let t = 0; t < n; t += 1) {
        const w = xAxis.weights[ox * xAxis.stride + t]!;
        const p = (y * sw + lo + t) * 4;
        r += premult[p]! * w;
        g += premult[p + 1]! * w;
        b += premult[p + 2]! * w;
        a += premult[p + 3]! * w;
      }
      const q = (y * width + ox) * 4;
      horizontal[q] = r;
      horizontal[q + 1] = g;
      horizontal[q + 2] = b;
      horizontal[q + 3] = a;
    }
  }

  const yAxis = axisCoefficients(sh, height);
  const out = createImage(width, height);
  for (let oy = 0; oy < height; oy += 1) {
    const lo = yAxis.start[oy]!;
    const n = yAxis.count[oy]!;
    for (let x = 0; x < width; x += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let t = 0; t < n; t += 1) {
        const w = yAxis.weights[oy * yAxis.stride + t]!;
        const p = ((lo + t) * width + x) * 4;
        r += horizontal[p]! * w;
        g += horizontal[p + 1]! * w;
        b += horizontal[p + 2]! * w;
        a += horizontal[p + 3]! * w;
      }
      const alpha = Math.round(Math.min(255, Math.max(0, a)));
      if (alpha === 0) continue;
      const inverse = 255 / a;
      const q = (oy * width + x) * 4;
      out.data[q] = Math.round(r * inverse);
      out.data[q + 1] = Math.round(g * inverse);
      out.data[q + 2] = Math.round(b * inverse);
      out.data[q + 3] = alpha;
    }
  }
  return out;
}
