import { PNG } from 'pngjs';

/*
 * Deterministic upload fixtures. Everything here is plain IEEE arithmetic (+ - * / sqrt, no sin/cos),
 * so the pixels are identical on every machine. Run `node scripts/build-upload-fixtures.mjs` to rewrite
 * the committed PNGs; tests/unit/shared/pipeline/upload-fixtures.test.ts proves they still match.
 */

export interface RasterImage {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

type Rgb = readonly [number, number, number];
interface Shape {
  sdf: (x: number, y: number) => number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

function raster(width: number, height: number): RasterImage {
  return { width, height, data: new Uint8ClampedArray(width * height * 4) };
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function capsule(ax: number, ay: number, bx: number, by: number, r: number): Shape {
  const bax = bx - ax;
  const bay = by - ay;
  const len2 = bax * bax + bay * bay;
  return {
    sdf: (px, py) => {
      const pax = px - ax;
      const pay = py - ay;
      const t = len2 === 0 ? 0 : clamp01((pax * bax + pay * bay) / len2);
      const dx = pax - bax * t;
      const dy = pay - bay * t;
      return Math.sqrt(dx * dx + dy * dy) - r;
    },
    x0: Math.min(ax, bx) - r - 1,
    y0: Math.min(ay, by) - r - 1,
    x1: Math.max(ax, bx) + r + 1,
    y1: Math.max(ay, by) + r + 1,
  };
}

function circle(cx: number, cy: number, r: number): Shape {
  return capsule(cx, cy, cx, cy, r);
}

function roundedBox(cx: number, cy: number, hw: number, hh: number, r: number): Shape {
  return {
    sdf: (px, py) => {
      const qx = Math.abs(px - cx) - (hw - r);
      const qy = Math.abs(py - cy) - (hh - r);
      const ox = Math.max(qx, 0);
      const oy = Math.max(qy, 0);
      return Math.sqrt(ox * ox + oy * oy) + Math.min(Math.max(qx, qy), 0) - r;
    },
    x0: cx - hw - 1,
    y0: cy - hh - 1,
    x1: cx + hw + 1,
    y1: cy + hh + 1,
  };
}

function paint(image: RasterImage, shape: Shape, color: Rgb, opacity = 1): void {
  const xs = Math.max(0, Math.floor(shape.x0));
  const xe = Math.min(image.width - 1, Math.ceil(shape.x1));
  const ys = Math.max(0, Math.floor(shape.y0));
  const ye = Math.min(image.height - 1, Math.ceil(shape.y1));
  for (let y = ys; y <= ye; y += 1) {
    for (let x = xs; x <= xe; x += 1) {
      const coverage = clamp01(0.5 - shape.sdf(x + 0.5, y + 0.5)) * opacity;
      if (coverage <= 0) continue;
      const i = (y * image.width + x) * 4;
      const dstA = image.data[i + 3]! / 255;
      const outA = coverage + dstA * (1 - coverage);
      for (let c = 0; c < 3; c += 1) {
        image.data[i + c] = Math.round((color[c]! * coverage + image.data[i + c]! * dstA * (1 - coverage)) / outA);
      }
      image.data[i + 3] = Math.round(outA * 255);
    }
  }
}

export interface FigureSpec {
  cx: number;
  footY: number;
  scale: number;
  /** Positive pushes the left arm out and pulls the right arm in; negative does the opposite. */
  swing: number;
  stride: number;
}

export interface FigureAnchors {
  leftTip: { x: number; y: number };
  rightTip: { x: number; y: number };
  tipRadius: number;
  headTop: number;
}

const BODY: Rgb = [46, 125, 170];
const LEGS: Rgb = [30, 85, 120];
const HEAD: Rgb = [240, 150, 60];
const EYE: Rgb = [25, 25, 35];
const BELLY: Rgb = [150, 205, 230];

/** A simple full-body character: feet end at spec.footY, the head is the topmost part. */
export function drawFigure(image: RasterImage, spec: FigureSpec): FigureAnchors {
  const { cx, footY, scale: s, swing, stride } = spec;
  const hipY = footY - 92 * s;
  const shoulderY = hipY - 70 * s;
  const legR = 8 * s;
  paint(image, capsule(cx - 12 * s, hipY, cx - 12 * s - stride * s, footY - legR, legR), LEGS);
  paint(image, capsule(cx + 12 * s, hipY, cx + 12 * s + stride * s, footY - legR, legR), LEGS);
  paint(image, roundedBox(cx, hipY - 36 * s, 25 * s, 44 * s, 14 * s), BODY);
  paint(image, roundedBox(cx, hipY - 30 * s, 13 * s, 22 * s, 8 * s), BELLY, 0.85);
  const tipR = 7 * s;
  const left = { x: cx - (32 + swing) * s, y: shoulderY + 55 * s };
  const right = { x: cx + (32 - swing) * s, y: shoulderY + 55 * s };
  paint(image, capsule(cx - 27 * s, shoulderY + 6 * s, left.x, left.y, tipR), BODY);
  paint(image, capsule(cx + 27 * s, shoulderY + 6 * s, right.x, right.y, tipR), BODY);
  const headY = hipY - 98 * s;
  paint(image, circle(cx - 13 * s, headY - 20 * s, 7 * s), HEAD);
  paint(image, circle(cx + 13 * s, headY - 20 * s, 7 * s), HEAD);
  paint(image, circle(cx, headY, 21 * s), HEAD);
  paint(image, circle(cx + 8 * s, headY - 3 * s, 2.6 * s), EYE);
  return { leftTip: left, rightTip: right, tipRadius: tipR, headTop: headY - 27 * s };
}

function speck(image: RasterImage, x: number, y: number): void {
  image.data.set([255, 255, 255, 255], (y * image.width + x) * 4);
}

export type PartAnchor = 'rightTip' | 'leftTip' | 'headTop';

export interface PartSpec {
  anchor: PartAnchor;
  /** Empty pixels between the figure and the detached part, along the part's axis. */
  gap: number;
  radius: number;
}

const SPARK: Rgb = [250, 215, 80];

function drawPart(image: RasterImage, anchors: FigureAnchors, cx: number, part: PartSpec): void {
  if (part.anchor === 'rightTip') {
    const { x, y } = anchors.rightTip;
    paint(image, circle(x + anchors.tipRadius + part.gap + part.radius, y, part.radius), SPARK);
  } else if (part.anchor === 'leftTip') {
    const { x, y } = anchors.leftTip;
    paint(image, circle(x - anchors.tipRadius - part.gap - part.radius, y, part.radius), SPARK);
  } else {
    paint(image, circle(cx, anchors.headTop - part.gap - part.radius, part.radius), SPARK);
  }
}

export interface StripFigure {
  cx: number;
  swing: number;
  stride: number;
  parts?: PartSpec[];
}

export interface StripLayout {
  width: number;
  height: number;
  footY: number;
  scale: number;
  figures: StripFigure[];
  specks: Array<{ x: number; y: number }>;
}

export const ANCHOR_FIGURE = { width: 256, height: 384, footY: 360, scale: 1.4, cx: 128, swing: 8, stride: 14 } as const;

export const STRIP_UNEVEN_4: StripLayout = {
  width: 1024,
  height: 256,
  footY: 236,
  scale: 0.9,
  figures: [
    { cx: 118, swing: 10, stride: 14, parts: [{ anchor: 'rightTip', gap: 8, radius: 6 }] },
    { cx: 352, swing: -6, stride: 6, parts: [{ anchor: 'leftTip', gap: 9, radius: 5 }] },
    {
      cx: 604,
      swing: 14,
      stride: 16,
      parts: [
        { anchor: 'rightTip', gap: 8, radius: 6 },
        { anchor: 'headTop', gap: 10, radius: 5 },
      ],
    },
    { cx: 902, swing: -12, stride: 8, parts: [{ anchor: 'leftTip', gap: 8, radius: 6 }] },
  ],
  specks: [
    { x: 240, y: 60 },
    { x: 480, y: 200 },
    { x: 780, y: 40 },
  ],
};

/** Figures 2 and 3 reach into each other, so they form one connected shape that the slicer cannot split. */
export const STRIP_TOUCHING: StripLayout = {
  width: 1024,
  height: 256,
  footY: 236,
  scale: 0.9,
  figures: [
    { cx: 128, swing: 4, stride: 10 },
    { cx: 380, swing: -22, stride: 8 },
    { cx: 480, swing: 22, stride: 12 },
    { cx: 800, swing: -6, stride: 14 },
  ],
  specks: [
    { x: 250, y: 90 },
    { x: 960, y: 200 },
  ],
};

export function drawStrip(layout: StripLayout): RasterImage {
  const image = raster(layout.width, layout.height);
  for (const figure of layout.figures) {
    const anchors = drawFigure(image, {
      cx: figure.cx,
      footY: layout.footY,
      scale: layout.scale,
      swing: figure.swing,
      stride: figure.stride,
    });
    for (const part of figure.parts ?? []) drawPart(image, anchors, figure.cx, part);
  }
  for (const { x, y } of layout.specks) speck(image, x, y);
  return image;
}

export function buildAnchorFigure(): RasterImage {
  const { width, height, footY, scale, cx, swing, stride } = ANCHOR_FIGURE;
  const image = raster(width, height);
  drawFigure(image, { cx, footY, scale, swing, stride });
  return image;
}

export const buildStripUneven4 = (): RasterImage => drawStrip(STRIP_UNEVEN_4);
export const buildStripTouching = (): RasterImage => drawStrip(STRIP_TOUCHING);

/**
 * 256x256 fully opaque unstructured noise: every pixel an independent pseudorandom
 * colour from a fixed-seed LCG (high bits only, plain integer arithmetic). The pixel
 * pass uploads it to prove grid detection reports low confidence instead of a lattice.
 */
export const NOISE_256 = { width: 256, height: 256 } as const;

export function buildNoise256(): RasterImage {
  const image = raster(NOISE_256.width, NOISE_256.height);
  let state = 0x9e3779b9 >>> 0;
  const nextByte = (): number => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return (state >>> 23) & 0xff;
  };
  for (let i = 0; i < NOISE_256.width * NOISE_256.height; i += 1) {
    image.data.set([nextByte(), nextByte(), nextByte(), 255], i * 4);
  }
  return image;
}

export function encodeFixturePng(image: RasterImage): Uint8Array {
  const png = new PNG({ width: image.width, height: image.height });
  png.data.set(image.data);
  return PNG.sync.write(png);
}

export const UPLOAD_FIXTURES = {
  'anchor-figure.png': buildAnchorFigure,
  'strip-uneven-4.png': buildStripUneven4,
  'strip-touching.png': buildStripTouching,
  'noise-256.png': buildNoise256,
} as const;
