import { assertImage, createImage, cropImage, type Box, type RgbaImage } from '../image/rgba';
import { alphaBounds } from './alpha';
import { roundUpToMultiple, type CellSize } from './align';

/** The two locally built photo cycles. */
export type CycleKind = 'idle' | 'walk';

/** Frame counts of the decided cycle shapes; a cycle never has fewer than two frames. */
export const IDLE_BOB_FRAME_COUNT = 6;
export const WALK_CYCLE_FRAME_COUNT = 8;

export interface CycleMotion {
  index: number;
  /** Vertical offset of the pivot in pixels; negative is up, positive is down. */
  bobY: number;
  /** Horizontal scale about the pivot. */
  scaleX: number;
  /** Vertical scale about the pivot. */
  scaleY: number;
  /** How far the subject's top edge leans right in pixels; negative leans left. */
  leanX: number;
}

export interface CycleOptions {
  /** Bob amplitude as a fraction of the subject height. Default 0.04 (idle) / 0.03 (walk). */
  bob?: number;
  /** Squash/stretch as a fraction of the subject size. Default 0.03 (idle); walk never scales. */
  squash?: number;
  /** Lean as a fraction of the subject height. Default 0.06 (walk); idle never leans. */
  lean?: number;
  /** A cell the project already uses; it is kept when it fits and grown to the requirement when not. */
  cell?: CellSize | null;
}

export interface CycleResult {
  kind: CycleKind;
  frameCount: number;
  /** One image per frame in play order, every one exactly `cell` sized. */
  frames: RgbaImage[];
  /** The fixed cell every frame shares, a multiple of 16 like every project cell. */
  cell: CellSize;
  /** Normalised bottom-centre pivot, the same convention as the align step. */
  pivot: { x: number; y: number };
  /** The pivot in cell pixels. */
  pivotPx: { x: number; y: number };
  /** The cell row the subject's feet rest on at bob 0. */
  baselineY: number;
  /** The subject box (alpha >= 16 bounds) used from the source image. */
  subject: Box;
  /**
   * The per-frame modulation. Every value is a function of `2π·i/N`, so the last frame flows into
   * the first with no scale or offset jump.
   */
  motion: CycleMotion[];
}

export interface PhotoCyclesResult {
  idle: CycleResult;
  walk: CycleResult;
  /** The one cell shared by both cycles, so the two clips can sit on one sheet. */
  cell: CellSize;
  pivot: { x: number; y: number };
  pivotPx: { x: number; y: number };
}

/** The smallest bob/lean we will apply, so a cycle visibly moves even for a tiny subject. */
const MIN_AMPLITUDE = 2;
/** Headroom in pixels around the motion envelope when sizing the cell. */
const CELL_MARGIN = 3;

interface CycleShape {
  frames: number;
  bob: number;
  squash: number;
  lean: number;
  /** Walk bobs up twice per lean cycle (one bob per step); idle swings down and up once. */
  bobAbs: boolean;
}

const CYCLE_SHAPES: Record<CycleKind, CycleShape> = {
  idle: { frames: IDLE_BOB_FRAME_COUNT, bob: 0.04, squash: 0.03, lean: 0, bobAbs: false },
  walk: { frames: WALK_CYCLE_FRAME_COUNT, bob: 0.03, squash: 0, lean: 0.06, bobAbs: true },
};

function resolveShape(kind: CycleKind, options: CycleOptions | undefined): CycleShape {
  if (kind !== 'idle' && kind !== 'walk') {
    throw new RangeError(`Unknown cycle kind "${String(kind)}"; expected "idle" or "walk".`);
  }
  const shape = CYCLE_SHAPES[kind];
  const bob = options?.bob ?? shape.bob;
  const squash = options?.squash ?? shape.squash;
  const lean = options?.lean ?? shape.lean;
  for (const [name, value] of [['bob', bob], ['squash', squash], ['lean', lean]] as const) {
    if (!Number.isFinite(value) || value < 0) {
      throw new RangeError(`${name} must be a finite fraction 0 or more, got ${String(value)}.`);
    }
  }
  if (squash >= 0.9) {
    throw new RangeError(`squash must stay below 0.9 so the subject keeps its shape, got ${String(squash)}.`);
  }
  if (options?.cell) {
    const { w, h } = options.cell;
    if (!Number.isInteger(w) || !Number.isInteger(h) || w < 1 || h < 1) {
      throw new RangeError(`The cell must be a whole-pixel size, got ${w}x${h}.`);
    }
  }
  return { frames: shape.frames, bob, squash, lean, bobAbs: shape.bobAbs };
}

/**
 * The modulation of one frame. The lean amplitudes the shape does not use stay exactly 0 (and walk's
 * scale exactly 1), so only the motion the cycle shape defines is ever applied.
 */
function motionAt(index: number, shape: CycleShape, amplitudes: { bob: number; lean: number }): CycleMotion {
  const t = (2 * Math.PI * index) / shape.frames;
  const s = Math.sin(t);
  const scaleY = 1 + shape.squash * s;
  // `|sin|` gives the walk two up-bobs per lean cycle (one per step); both are periodic in 2π·i/N.
  const swing = shape.bobAbs ? Math.abs(s) : s;
  return {
    index,
    // `s === 0` keeps the rest frame at +0 instead of the -0 of `-amplitude * 0`.
    bobY: s === 0 ? 0 : -amplitudes.bob * swing,
    // 1/scaleY keeps the silhouette's area constant while it squashes and stretches.
    scaleX: 1 / scaleY,
    scaleY,
    leanX: amplitudes.lean * s,
  };
}

function requiredCell(subject: RgbaImage, motion: readonly CycleMotion[]): CellSize {
  const w = subject.width;
  const h = subject.height;
  let halfExtra = 0;
  let upShift = 0;
  for (const m of motion) {
    halfExtra = Math.max(halfExtra, Math.abs(m.leanX), (w / 2) * Math.abs(m.scaleX - 1));
    upShift = Math.max(upShift, -m.bobY + h * Math.max(0, m.scaleY - 1));
  }
  return {
    w: roundUpToMultiple(Math.ceil(w + 2 * (halfExtra + CELL_MARGIN))),
    h: roundUpToMultiple(Math.ceil(h + upShift + 2 * CELL_MARGIN + 2)),
  };
}

/** Straight RGBA premultiplied into floats, so empty pixels cannot bleed their colour into the subject. */
function premultiply(subject: RgbaImage): Float64Array {
  const pm = new Float64Array(subject.width * subject.height * 4);
  const d = subject.data;
  for (let i = 0; i < pm.length; i += 4) {
    const a = d[i + 3]!;
    pm[i] = (d[i]! * a) / 255;
    pm[i + 1] = (d[i + 1]! * a) / 255;
    pm[i + 2] = (d[i + 2]! * a) / 255;
    pm[i + 3] = a;
  }
  return pm;
}

/** Bilinear sample of the premultiplied subject at continuous coordinates; outside is transparent. */
function samplePremultiplied(
  pm: Float64Array,
  w: number,
  h: number,
  u: number,
  v: number,
): [number, number, number, number] {
  const ub = Math.floor(u - 0.5);
  const vb = Math.floor(v - 0.5);
  const uf = u - 0.5 - ub;
  const vf = v - 0.5 - vb;
  const out = [0, 0, 0, 0];
  for (let dy = 0; dy <= 1; dy += 1) {
    const py = vb + dy;
    if (py < 0 || py >= h) continue;
    const wy = dy === 0 ? 1 - vf : vf;
    for (let dx = 0; dx <= 1; dx += 1) {
      const px = ub + dx;
      if (px < 0 || px >= w) continue;
      const weight = (dx === 0 ? 1 - uf : uf) * wy;
      const i = (py * w + px) * 4;
      out[0] = (out[0] ?? 0) + pm[i]! * weight;
      out[1] = (out[1] ?? 0) + pm[i + 1]! * weight;
      out[2] = (out[2] ?? 0) + pm[i + 2]! * weight;
      out[3] = (out[3] ?? 0) + pm[i + 3]! * weight;
    }
  }
  return [out[0]!, out[1]!, out[2]!, out[3]!];
}

interface FrameGeometry {
  cell: CellSize;
  /** Cell column the subject's left edge rests on at scale 1 and lean 0. */
  anchorX: number;
  /** Cell row the subject's feet rest on at bob 0. */
  baselineY: number;
}

/**
 * Renders one frame by inverse-mapping the cell onto the subject with the frame's affine motion
 * (scale, shear and translation about the bottom-centre pivot). Integer-aligned rest poses sample
 * exact pixels, so frame 0 is the subject byte for byte.
 */
function renderFrame(subject: RgbaImage, geometry: FrameGeometry, m: CycleMotion): RgbaImage {
  const { cell, anchorX, baselineY } = geometry;
  const w = subject.width;
  const h = subject.height;
  const pm = premultiply(subject);
  const out = createImage(cell.w, cell.h);
  const data = out.data;
  for (let y = 0; y < cell.h; y += 1) {
    const v = h + (y + 0.5 - (baselineY + 1) - m.bobY) / m.scaleY;
    for (let x = 0; x < cell.w; x += 1) {
      const u = w / 2 + (x + 0.5 - anchorX - w / 2 - m.leanX * (1 - v / h)) / m.scaleX;
      const [pr, pg, pb, a] = samplePremultiplied(pm, w, h, u, v);
      if (a <= 0) continue; // the cell starts fully transparent
      const scale = 255 / a;
      const i = (y * cell.w + x) * 4;
      data[i] = Math.min(255, Math.max(0, Math.round(pr * scale)));
      data[i + 1] = Math.min(255, Math.max(0, Math.round(pg * scale)));
      data[i + 2] = Math.min(255, Math.max(0, Math.round(pb * scale)));
      data[i + 3] = Math.min(255, Math.round(a));
    }
  }
  return out;
}

/**
 * Builds one photo cycle from a cutout: **idle bob** = 6 frames of vertical bob plus a slight
 * squash/stretch about the bottom-centre pivot; **walk** = 8 frames of alternating lean plus bob.
 * Every frame sits in the same fixed cell (a multiple of 16) on the same bottom-centre pivot, no
 * frame is empty, and all motion is periodic in `2π·i/N` so the loop closes seamlessly.
 */
export function buildCycle(image: RgbaImage, kind: CycleKind, options?: CycleOptions): CycleResult {
  assertImage(image);
  const shape = resolveShape(kind, options);
  const bounds = alphaBounds(image);
  if (!bounds) {
    throw new RangeError('The image has no visible pixels (alpha 16 or more), so there is nothing to animate.');
  }
  const subject = cropImage(image, bounds);
  // A bob always applies; a lean the shape does not use stays exactly 0 (no minimum floor).
  const amplitudes = {
    bob: Math.max(MIN_AMPLITUDE, subject.height * shape.bob),
    lean: shape.lean > 0 ? Math.max(MIN_AMPLITUDE, subject.height * shape.lean) : 0,
  };
  const motion = Array.from({ length: shape.frames }, (_, i) => motionAt(i, shape, amplitudes));

  const required = requiredCell(subject, motion);
  const cell: CellSize = options?.cell
    ? { w: Math.max(options.cell.w, required.w), h: Math.max(options.cell.h, required.h) }
    : required;
  const geometry: FrameGeometry = { cell, anchorX: Math.floor((cell.w - subject.width) / 2), baselineY: cell.h - CELL_MARGIN };

  const frames = motion.map((m) => renderFrame(subject, geometry, m));
  for (const frame of frames) {
    if (alphaBounds(frame) === null) {
      throw new RangeError(`Cycle frame came out empty; the cell ${cell.w}x${cell.h} does not hold the motion.`);
    }
  }

  return {
    kind,
    frameCount: shape.frames,
    frames,
    cell,
    pivot: { x: 0.5, y: 1 },
    pivotPx: { x: cell.w / 2, y: cell.h },
    baselineY: geometry.baselineY,
    subject: bounds,
    motion,
  };
}

/** Builds the idle bob and the walk cycle from one cutout on a single shared cell and pivot. */
export function buildPhotoCycles(image: RgbaImage, options?: CycleOptions): PhotoCyclesResult {
  const idle = buildCycle(image, 'idle', options);
  const walk = buildCycle(image, 'walk', options);
  const cell: CellSize = { w: Math.max(idle.cell.w, walk.cell.w), h: Math.max(idle.cell.h, walk.cell.h) };
  const shared: CycleOptions = { ...options, cell };
  return {
    idle: buildCycle(image, 'idle', shared),
    walk: buildCycle(image, 'walk', shared),
    cell,
    pivot: { x: 0.5, y: 1 },
    pivotPx: { x: cell.w / 2, y: cell.h },
  };
}
