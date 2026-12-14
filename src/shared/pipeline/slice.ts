import { assertImage, createImage, cropImage, type Box, type RgbaImage } from '../image/rgba';
import { ALPHA_THRESHOLD } from './alpha';

/** Parts closer than this share of the image width to a figure belong to it. */
const JOIN_DISTANCE_SHARE = 0.02;
/** A component is a speck below max(this many pixels, SPECK_SHARE of the image). */
const SPECK_MIN_AREA = 16;
const SPECK_SHARE = 0.0001;
/** A component is a figure when it is at least this fraction of the largest one. */
const FIGURE_FRACTION = 0.2;

export interface SliceOptions {
  /** How many frames the user asked for; `null`/omitted means "whatever is found". */
  requested?: number | null;
  /** Largest empty gap, in pixels, across which a part still joins its figure. */
  joinDistance?: number;
  /** Components smaller than this many pixels are dropped and counted. */
  speckArea?: number;
  figureFraction?: number;
}

export type SliceStatus = 'match' | 'mismatch' | 'empty';

export interface SliceResult {
  /** Reading order: rows top to bottom, each row left to right. */
  boxes: Box[];
  requested: number | null;
  found: number;
  /** `mismatch` is a normal result: the boxes are what was really found, never padded or trimmed to the request. */
  status: SliceStatus;
  /** Plain text for the UI: `requested 6, found 5` or `found 5`. */
  message: string;
  rows: number;
  specksDropped: number;
  partsMerged: number;
  /** Substantial components that are neither figures nor within reach of one; each keeps its own box. */
  strays: number;
  joinDistance: number;
  speckArea: number;
}

export function defaultJoinDistance(width: number): number {
  return Math.round(width * JOIN_DISTANCE_SHARE);
}

export function defaultSpeckArea(width: number, height: number): number {
  return Math.max(SPECK_MIN_AREA, width * height * SPECK_SHARE);
}

interface Component {
  id: number;
  area: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** 8-connected components of the pixels with alpha >= ALPHA_THRESHOLD. Label 0 is background. */
function labelComponents(image: RgbaImage): { labels: Int32Array; components: Component[] } {
  const { width, height, data } = image;
  const labels = new Int32Array(width * height);
  const stack = new Int32Array(width * height);
  const components: Component[] = [];
  for (let start = 0; start < labels.length; start += 1) {
    if (labels[start] !== 0 || data[start * 4 + 3]! < ALPHA_THRESHOLD) continue;
    const id = components.length + 1;
    const component: Component = { id, area: 0, x0: width, y0: height, x1: -1, y1: -1 };
    let top = 0;
    stack[top++] = start;
    labels[start] = id;
    while (top > 0) {
      const p = stack[--top]!;
      const x = p % width;
      const y = (p - x) / width;
      component.area += 1;
      if (x < component.x0) component.x0 = x;
      if (x > component.x1) component.x1 = x;
      if (y < component.y0) component.y0 = y;
      if (y > component.y1) component.y1 = y;
      for (let dy = -1; dy <= 1; dy += 1) {
        const ny = y + dy;
        if (ny < 0 || ny >= height) continue;
        for (let dx = -1; dx <= 1; dx += 1) {
          const nx = x + dx;
          if (nx < 0 || nx >= width) continue;
          const q = ny * width + nx;
          if (labels[q] !== 0 || data[q * 4 + 3]! < ALPHA_THRESHOLD) continue;
          labels[q] = id;
          stack[top++] = q;
        }
      }
    }
    components.push(component);
  }
  return { labels, components };
}

interface Extent {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** Empty pixels between two inclusive extents along the looser axis; 0 when they touch or overlap. */
function gap(a: Extent, b: Extent): number {
  const gapX = Math.max(0, a.x0 - b.x1 - 1, b.x0 - a.x1 - 1);
  const gapY = Math.max(0, a.y0 - b.y1 - 1, b.y0 - a.y1 - 1);
  return Math.max(gapX, gapY);
}

interface Group extends Extent {
  /** Labels whose pixels belong to this box. */
  labels: number[];
  /** Extents of every member, so a chain of parts can be followed one hop at a time. */
  members: Extent[];
}

function newGroup(component: Component): Group {
  const extent = { x0: component.x0, y0: component.y0, x1: component.x1, y1: component.y1 };
  return { ...extent, labels: [component.id], members: [extent] };
}

/** The status and plain-text message for `found` figures against a `requested` count (`null` = no request). */
export function describeResult(requested: number | null, found: number): { status: SliceStatus; message: string } {
  if (found === 0) return { status: 'empty', message: requested === null ? 'found 0' : `requested ${requested}, found 0` };
  if (requested !== null && requested !== found) return { status: 'mismatch', message: `requested ${requested}, found ${found}` };
  return { status: 'match', message: `found ${found}` };
}

function checkOptions(options: SliceOptions): void {
  const { requested, joinDistance, speckArea, figureFraction } = options;
  if (requested !== undefined && requested !== null && (!Number.isInteger(requested) || requested < 1)) {
    throw new RangeError(`The requested frame count must be a whole number of at least 1, got ${requested}.`);
  }
  if (joinDistance !== undefined && !(Number.isFinite(joinDistance) && joinDistance >= 0)) {
    throw new RangeError(`The join distance must be 0 or more, got ${joinDistance}.`);
  }
  if (speckArea !== undefined && !(Number.isFinite(speckArea) && speckArea >= 0)) {
    throw new RangeError(`The speck area must be 0 or more, got ${speckArea}.`);
  }
  if (figureFraction !== undefined && !(figureFraction > 0 && figureFraction <= 1)) {
    throw new RangeError(`The figure fraction must be above 0 and at most 1, got ${figureFraction}.`);
  }
}

interface Analysis {
  result: SliceResult;
  labels: Int32Array;
  /** Index into `result.boxes` for each component label; -1 for specks. Index 0 (background) is -1. */
  owner: Int32Array;
}

function analyze(image: RgbaImage, options: SliceOptions): Analysis {
  assertImage(image);
  checkOptions(options);
  const { width, height } = image;
  const requested = options.requested ?? null;
  const joinDistance = options.joinDistance ?? defaultJoinDistance(width);
  const speckArea = options.speckArea ?? defaultSpeckArea(width, height);
  const figureFraction = options.figureFraction ?? FIGURE_FRACTION;

  const { labels, components } = labelComponents(image);
  const kept = components.filter((c) => c.area >= speckArea);
  const specksDropped = components.length - kept.length;

  const largest = kept.reduce((max, c) => Math.max(max, c.area), 0);
  const groups: Group[] = [];
  let pending: Component[] = [];
  for (const component of kept) {
    if (component.area >= largest * figureFraction) groups.push(newGroup(component));
    else pending.push(component);
  }

  // Each round joins every part that is within reach of a group as it stood at the start of the round, so a
  // chain of parts follows its figure hop by hop. A part within reach of two groups joins the nearer one
  // (the earlier group on a tie), and two figures are never merged with each other.
  const figureGroups = groups.slice();
  let partsMerged = 0;
  while (pending.length > 0) {
    const joins: Array<{ component: Component; group: Group }> = [];
    for (const component of pending) {
      let best: Group | null = null;
      let bestGap = Infinity;
      for (const group of figureGroups) {
        // A group's extent contains every member, so a gap to it is a lower bound for the gap to any member.
        const toExtent = gap(component, group);
        if (toExtent > joinDistance || toExtent >= bestGap) continue;
        for (const member of group.members) {
          const d = gap(component, member);
          if (d < bestGap && d <= joinDistance) {
            bestGap = d;
            best = group;
          }
        }
      }
      if (best) joins.push({ component, group: best });
    }
    if (joins.length === 0) break;
    for (const { component, group } of joins) {
      group.labels.push(component.id);
      group.members.push({ x0: component.x0, y0: component.y0, x1: component.x1, y1: component.y1 });
      group.x0 = Math.min(group.x0, component.x0);
      group.y0 = Math.min(group.y0, component.y0);
      group.x1 = Math.max(group.x1, component.x1);
      group.y1 = Math.max(group.y1, component.y1);
    }
    partsMerged += joins.length;
    const joined = new Set(joins.map((j) => j.component));
    pending = pending.filter((c) => !joined.has(c));
  }
  for (const component of pending) groups.push(newGroup(component));
  const strays = pending.length;

  // Rows: boxes that share at least one pixel row with the row built so far belong together, so a short
  // figure next to a tall one stays in one row. Within a row, left edge decides.
  const byTop = [...groups].sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
  const rows: Group[][] = [];
  let rowBottom = -1;
  for (const group of byTop) {
    const row = rows[rows.length - 1];
    if (row && group.y0 <= rowBottom) {
      row.push(group);
      rowBottom = Math.max(rowBottom, group.y1);
    } else {
      rows.push([group]);
      rowBottom = group.y1;
    }
  }
  const ordered = rows.flatMap((row) => row.sort((a, b) => a.x0 - b.x0 || a.y0 - b.y0));

  const owner = new Int32Array(components.length + 1).fill(-1);
  ordered.forEach((group, index) => {
    for (const label of group.labels) owner[label] = index;
  });
  const boxes = ordered.map((g) => ({ x: g.x0, y: g.y0, w: g.x1 - g.x0 + 1, h: g.y1 - g.y0 + 1 }));
  const { status, message } = describeResult(requested, boxes.length);
  return {
    result: { boxes, requested, found: boxes.length, status, message, rows: rows.length, specksDropped, partsMerged, strays, joinDistance, speckArea },
    labels,
    owner,
  };
}

/**
 * Finds the figures of a sprite strip or sheet from the pixels, never from the nominal grid: alpha >= 16 is
 * content, 8-connected components are classified as figures, parts (merged into the nearest figure within the
 * join distance) and specks (dropped and counted). The boxes come back in reading order.
 */
export function sliceStrip(image: RgbaImage, options: SliceOptions = {}): SliceResult {
  return analyze(image, options).result;
}

/**
 * Like `sliceStrip`, plus one frame per box. A frame keeps the native pixels of its own figure and clears
 * the pixels of every other component inside the box (a neighbour that overlaps the bounding box, a speck),
 * so overlapping boxes never leak a neighbour into a frame. Pixels under the alpha threshold are copied as they are.
 */
export function sliceFrames(image: RgbaImage, options: SliceOptions = {}): { result: SliceResult; frames: RgbaImage[] } {
  const { result, labels, owner } = analyze(image, options);
  const frames = result.boxes.map((box, index) => {
    const frame = createImage(box.w, box.h);
    for (let y = 0; y < box.h; y += 1) {
      const rowStart = (box.y + y) * image.width + box.x;
      for (let x = 0; x < box.w; x += 1) {
        const label = labels[rowStart + x]!;
        if (label !== 0 && owner[label] !== index) continue;
        const from = (rowStart + x) * 4;
        frame.data.set(image.data.subarray(from, from + 4), (y * box.w + x) * 4);
      }
    }
    return frame;
  });
  return { result, frames };
}

/** Plain crops, in the order given. Used for manual boxes, which are taken exactly as drawn. */
export function extractFrames(image: RgbaImage, boxes: readonly Box[]): RgbaImage[] {
  assertImage(image);
  return boxes.map((box) => cropImage(image, box));
}

/** The boxes to use: the manual ones verbatim (order included, even an empty list) or else the automatic ones. */
export function resolveBoxes(automatic: readonly Box[], manual: readonly Box[] | null | undefined): Box[] {
  return (manual ?? automatic).map(({ x, y, w, h }) => ({ x, y, w, h }));
}

export interface BoxIssue {
  index: number;
  message: string;
}

/** One issue per box that is not a whole-pixel, non-empty rectangle inside the image. */
export function validateBoxes(boxes: readonly Box[], width: number, height: number): BoxIssue[] {
  const issues: BoxIssue[] = [];
  boxes.forEach((box, index) => {
    const { x, y, w, h } = box;
    let message: string | null = null;
    if (![x, y, w, h].every(Number.isInteger)) message = 'Box edges must be whole pixels.';
    else if (w < 1 || h < 1) message = 'A box needs a width and height of at least 1 pixel.';
    else if (x < 0 || y < 0 || x + w > width || y + h > height) message = `The box leaves the ${width}x${height} image.`;
    if (message) issues.push({ index, message });
  });
  return issues;
}
