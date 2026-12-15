import { PNG } from 'pngjs';
import type { RgbaImage } from '../../../src/shared/image/rgba';

/*
 * Deterministic normal-map test fixtures.
 * Everything uses plain IEEE 754 arithmetic (+ - * / Math.sqrt, no trig),
 * so pixels are identical on every machine. Run `node scripts/build-normal-fixtures.mjs`
 * to rewrite the committed PNGs; normals.test.ts verifies they match byte-for-byte.
 */

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function ellipseSdf(px: number, py: number, cx: number, cy: number, rx: number, ry: number): number {
  const dx = (px - cx) / rx;
  const dy = (py - cy) / ry;
  const r = Math.sqrt(dx * dx + dy * dy);
  return (r - 1) * Math.min(rx, ry);
}

function capsuleSdf(px: number, py: number, ax: number, ay: number, bx: number, by: number, r: number): number {
  const bax = bx - ax;
  const bay = by - ay;
  const len2 = bax * bax + bay * bay;
  const pax = px - ax;
  const pay = py - ay;
  const t = len2 === 0 ? 0 : clamp01((pax * bax + pay * bay) / len2);
  const dx = pax - bax * t;
  const dy = pay - bay * t;
  return Math.sqrt(dx * dx + dy * dy) - r;
}

/**
 * 64x64 sprite with an unmistakably asymmetric silhouette (left-leaning crest, notched left waist,
 * protruding right arm/fin, soft anti-aliased edges), nonuniform interior luminance (gradient,
 * bright raised badge, dark recessed groove), and non-zero hidden RGB under transparent pixels.
 */
export function buildAsymmetricSprite(): RgbaImage {
  const width = 64;
  const height = 64;
  const data = new Uint8ClampedArray(width * height * 4);

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const px = x + 0.5;
      const py = y + 0.5;

      // Union of asymmetric silhouette parts: torso, left-shifted upper crest, protruding right arm, wide lower base.
      const torso = ellipseSdf(px, py, 26, 35, 13, 17);
      const crest = capsuleSdf(px, py, 21, 14, 24, 21, 7.5);
      const rightArm = capsuleSdf(px, py, 34, 28, 51, 25, 5.2);
      const lowerFoot = ellipseSdf(px, py, 28, 49, 14, 5.5);
      // Carve a small notch on the lower-left waist to reinforce horizontal asymmetry.
      const waistNotch = capsuleSdf(px, py, 12, 41, 15, 41, 4.0);

      const rawUnion = Math.min(torso, crest, rightArm, lowerFoot);
      const sdf = Math.max(rawUnion, -waistNotch);
      const alpha = Math.round(clamp01(0.5 - sdf) * 255);
      const i = (y * width + x) * 4;

      if (alpha === 0) {
        // Deliberate non-zero RGB under alpha=0 in half the background to guard against transparent-RGB leaks.
        if ((x + y) % 3 === 0) {
          data[i] = 210;
          data[i + 1] = 45;
          data[i + 2] = 190;
          data[i + 3] = 0;
        }
        continue;
      }

      // Nonuniform base colour gradient across the silhouette (brighter upper-left, darker lower-right).
      const grad = clamp01(0.28 + 0.42 * (1 - x / width) + 0.25 * (1 - y / height));
      let r = Math.round(55 + 145 * grad);
      let g = Math.round(80 + 130 * grad);
      let b = Math.round(110 + 95 * grad);

      // Bright raised emblem on the torso interior (strong positive luminance bump).
      const badgeDist = Math.sqrt((px - 28) * (px - 28) + (py - 33) * (py - 33));
      if (badgeDist < 5.5) {
        const w = clamp01(1 - badgeDist / 5.5);
        r = Math.round(r + (250 - r) * w);
        g = Math.round(g + (240 - g) * w);
        b = Math.round(b + (205 - b) * w);
      }

      // Dark recessed visor/groove near the upper crest (strong negative luminance dip).
      const visorDist = capsuleSdf(px, py, 19, 17, 25, 18, 2.2);
      if (visorDist < 0.5) {
        const w = clamp01(0.5 - visorDist);
        r = Math.round(r * (1 - 0.85 * w) + 18 * 0.85 * w);
        g = Math.round(g * (1 - 0.85 * w) + 22 * 0.85 * w);
        b = Math.round(b * (1 - 0.85 * w) + 34 * 0.85 * w);
      }

      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
      data[i + 3] = alpha;
    }
  }

  return { width, height, data };
}

/**
 * Independent brute-force reference oracle for silhouette inflation (shares zero code with src/shared/pipeline/normals.ts).
 * Uses naive O(W^2 * H^2) exact Euclidean distance scan over all exterior pixels and the 1-pixel virtual border,
 * spherical bevel inflation + Rec. 709 luminance blend (weight 0.25), separable [1, 2, 1] / 4 blur, and 3x3 Sobel.
 */
export function referenceInflateNormalMap(sprite: RgbaImage): RgbaImage {
  const { width: w, height: h, data } = sprite;
  const ALPHA_THRESHOLD = 16;
  const luminanceWeight = 0.25;
  const strength = 1.0;

  // Collect every exterior coordinate, including the 1-pixel virtual border around the image.
  const exteriorX: number[] = [];
  const exteriorY: number[] = [];
  for (let x = -1; x <= w; x += 1) {
    exteriorX.push(x, x);
    exteriorY.push(-1, h);
  }
  for (let y = 0; y < h; y += 1) {
    exteriorX.push(-1, w);
    exteriorY.push(y, y);
  }
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      if (data[(y * w + x) * 4 + 3]! < ALPHA_THRESHOLD) {
        exteriorX.push(x);
        exteriorY.push(y);
      }
    }
  }

  const dist = new Float64Array(w * h);
  let maxDist = 0;
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      if (data[(y * w + x) * 4 + 3]! < ALPHA_THRESHOLD) {
        dist[y * w + x] = 0;
        continue;
      }
      let best = Infinity;
      for (let k = 0; k < exteriorX.length; k += 1) {
        const dx = x - exteriorX[k]!;
        const dy = y - exteriorY[k]!;
        const d2 = dx * dx + dy * dy;
        if (d2 < best) best = d2;
      }
      const d = Math.sqrt(best);
      dist[y * w + x] = d;
      if (d > maxDist) maxDist = d;
    }
  }

  const radius = maxDist;
  const lumaScale = Math.min(radius, 12);
  const heightField = new Float64Array(w * h);
  if (maxDist > 0) {
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const idx = y * w + x;
        const p = idx * 4;
        if (data[p + 3]! < ALPHA_THRESHOLD) continue;
        const t = Math.min(1, dist[idx]! / radius);
        const hInflate = radius * Math.sqrt(t * (2 - t));
        const luma = (0.2126 * data[p]! + 0.7152 * data[p + 1]! + 0.0722 * data[p + 2]!) / 255;
        heightField[idx] = (1 - luminanceWeight) * hInflate + luminanceWeight * lumaScale * luma;
      }
    }
  }

  const blurH = new Float64Array(w * h);
  const blur = new Float64Array(w * h);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const l = x > 0 ? heightField[y * w + x - 1]! : 0;
      const c = heightField[y * w + x]!;
      const r = x + 1 < w ? heightField[y * w + x + 1]! : 0;
      blurH[y * w + x] = (l + 2 * c + r) * 0.25;
    }
  }
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const u = y > 0 ? blurH[(y - 1) * w + x]! : 0;
      const c = blurH[y * w + x]!;
      const dn = y + 1 < h ? blurH[(y + 1) * w + x]! : 0;
      blur[y * w + x] = (u + 2 * c + dn) * 0.25;
    }
  }

  const sample = (x: number, y: number): number => (x < 0 || x >= w || y < 0 || y >= h ? 0 : blur[y * w + x]!);
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const p = (y * w + x) * 4;
      const a = data[p + 3]!;
      if (a === 0) {
        out[p] = 128;
        out[p + 1] = 128;
        out[p + 2] = 255;
        out[p + 3] = 0;
        continue;
      }
      const tl = sample(x - 1, y - 1);
      const tc = sample(x, y - 1);
      const tr = sample(x + 1, y - 1);
      const ml = sample(x - 1, y);
      const mr = sample(x + 1, y);
      const bl = sample(x - 1, y + 1);
      const bc = sample(x, y + 1);
      const br = sample(x + 1, y + 1);
      const gx = (-tl + tr - 2 * ml + 2 * mr - bl + br) / 8;
      const gy = (-tl - 2 * tc - tr + bl + 2 * bc + br) / 8;
      const nx0 = -gx * strength;
      const ny0 = gy * strength;
      const nz0 = 1;
      const len = Math.sqrt(nx0 * nx0 + ny0 * ny0 + nz0 * nz0);
      out[p] = Math.round(((nx0 / len) * 0.5 + 0.5) * 255);
      out[p + 1] = Math.round(((ny0 / len) * 0.5 + 0.5) * 255);
      out[p + 2] = Math.round(((nz0 / len) * 0.5 + 0.5) * 255);
      out[p + 3] = a;
    }
  }
  return { width: w, height: h, data: out };
}

export function encodeNormalFixturePng(image: RgbaImage): Uint8Array {
  const png = new PNG({ width: image.width, height: image.height });
  png.data.set(image.data);
  return PNG.sync.write(png);
}
