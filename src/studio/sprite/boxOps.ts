import type { Box } from '../../shared/image/rgba';

export type ResizeHandle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';

export const RESIZE_HANDLES: readonly ResizeHandle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

export function cloneBox(box: Box): Box {
  return { x: box.x, y: box.y, w: box.w, h: box.h };
}

export function cloneBoxes(boxes: readonly Box[]): Box[] {
  return boxes.map(cloneBox);
}

export function boxesEqual(a: readonly Box[], b: readonly Box[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i]!;
    const right = b[i]!;
    if (left.x !== right.x || left.y !== right.y || left.w !== right.w || left.h !== right.h) return false;
  }
  return true;
}

/** Clamps a box to whole-pixel, non-empty bounds inside an image of `width` x `height`. */
export function clampBox(box: Box, width: number, height: number): Box {
  const maxW = Math.max(1, Math.floor(width));
  const maxH = Math.max(1, Math.floor(height));
  const w = clamp(Math.round(box.w), 1, maxW);
  const h = clamp(Math.round(box.h), 1, maxH);
  const x = clamp(Math.round(box.x), 0, maxW - w);
  const y = clamp(Math.round(box.y), 0, maxH - h);
  return { x, y, w, h };
}

/** Picks a valid in-bounds starting rectangle when the user presses "Add box". */
export function createDefaultBox(existing: readonly Box[], width: number, height: number): Box {
  const maxW = Math.max(1, Math.floor(width));
  const maxH = Math.max(1, Math.floor(height));
  if (existing.length === 0) {
    return clampBox({ x: 0, y: 0, w: Math.max(1, Math.round(maxW / 4)), h: maxH }, maxW, maxH);
  }
  const last = existing[existing.length - 1]!;
  const w = clamp(Math.round(last.w), 1, maxW);
  const h = clamp(Math.round(last.h), 1, maxH);
  const rightMost = existing.reduce((max, b) => Math.max(max, b.x + b.w), 0);
  if (rightMost < maxW) {
    const available = maxW - rightMost;
    const nextW = available >= Math.min(w, 16) ? Math.min(w, available) : w;
    return clampBox({ x: rightMost, y: last.y, w: nextW, h }, maxW, maxH);
  }
  return clampBox({ x: Math.max(0, last.x + 16), y: last.y, w, h }, maxW, maxH);
}

/** Moves a box by whole pixels while preserving its width and height inside the image. */
export function moveBox(box: Box, dx: number, dy: number, width: number, height: number): Box {
  const w = clamp(Math.round(box.w), 1, Math.max(1, Math.floor(width)));
  const h = clamp(Math.round(box.h), 1, Math.max(1, Math.floor(height)));
  const x = clamp(Math.round(box.x + dx), 0, Math.max(0, Math.floor(width) - w));
  const y = clamp(Math.round(box.y + dy), 0, Math.max(0, Math.floor(height) - h));
  return { x, y, w, h };
}

/** Resizes a box from one of its eight edges or corners, keeping at least 1x1 inside the image. */
export function resizeBox(box: Box, handle: ResizeHandle, dx: number, dy: number, width: number, height: number): Box {
  const maxW = Math.max(1, Math.floor(width));
  const maxH = Math.max(1, Math.floor(height));
  const x0 = clamp(Math.round(box.x), 0, maxW - 1);
  const y0 = clamp(Math.round(box.y), 0, maxH - 1);
  const x1 = clamp(Math.round(box.x + box.w), x0 + 1, maxW);
  const y1 = clamp(Math.round(box.y + box.h), y0 + 1, maxH);

  const rx = Math.round(dx);
  const ry = Math.round(dy);

  const nx0 = handle.includes('w') ? clamp(x0 + rx, 0, x1 - 1) : x0;
  const nx1 = handle.includes('e') ? clamp(x1 + rx, x0 + 1, maxW) : x1;
  const ny0 = handle.includes('n') ? clamp(y0 + ry, 0, y1 - 1) : y0;
  const ny1 = handle.includes('s') ? clamp(y1 + ry, y0 + 1, maxH) : y1;

  return { x: nx0, y: ny0, w: nx1 - nx0, h: ny1 - ny0 };
}

/** Builds an in-bounds integer box from two pointer positions on the strip image. */
export function boxFromDrag(startX: number, startY: number, endX: number, endY: number, width: number, height: number): Box {
  const maxW = Math.max(1, Math.floor(width));
  const maxH = Math.max(1, Math.floor(height));
  const sx = clamp(Math.round(startX), 0, maxW);
  const sy = clamp(Math.round(startY), 0, maxH);
  const ex = clamp(Math.round(endX), 0, maxW);
  const ey = clamp(Math.round(endY), 0, maxH);

  let x0 = Math.min(sx, ex);
  let x1 = Math.max(sx, ex);
  if (x1 === x0) {
    if (x0 < maxW) x1 = x0 + 1;
    else x0 = Math.max(0, x1 - 1);
  }

  let y0 = Math.min(sy, ey);
  let y1 = Math.max(sy, ey);
  if (y1 === y0) {
    if (y0 < maxH) y1 = y0 + 1;
    else y0 = Math.max(0, y1 - 1);
  }

  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

export function updateBoxField(boxes: readonly Box[], index: number, patch: Partial<Box>): Box[] {
  return boxes.map((box, i) => (i === index ? { ...box, ...patch } : cloneBox(box)));
}

export function deleteBoxAt(boxes: readonly Box[], index: number): Box[] {
  return boxes.filter((_, i) => i !== index).map(cloneBox);
}

export function reorderBoxes(boxes: readonly Box[], fromIndex: number, toIndex: number): Box[] {
  if (fromIndex < 0 || fromIndex >= boxes.length || toIndex < 0 || toIndex >= boxes.length || fromIndex === toIndex) {
    return cloneBoxes(boxes);
  }
  const next = cloneBoxes(boxes);
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved!);
  return next;
}

const KNOWN_ACTION = /\b(idle|walk|run|jump|attack|hit|fall|dash|crouch|turn)\b/i;

/** Produces a clean, export-safe clip name that does not collide with `existingNames`. */
export function suggestClipName(label: string, existingNames: readonly string[]): string {
  const taken = new Set(existingNames.map((n) => n.trim()));
  const raw = label.trim();
  let base = '';
  const hasExt = /\.[a-z0-9]{2,5}$/i.test(raw);
  if (!hasExt && /\s/.test(raw)) {
    const match = KNOWN_ACTION.exec(raw);
    if (match?.[1]) base = match[1].toLowerCase();
  }
  if (!base) {
    base = raw
      .replace(/\.[a-z0-9]{2,5}$/i, '')
      // eslint-disable-next-line no-control-regex
      .replace(/[\\/:\u0000-\u001f\s]+/g, '-')
      .replace(/^\.+|\.+$/g, '')
      .replace(/^-+|-+$/g, '')
      .toLowerCase();
  }
  if (!base) {
    let n = 1;
    while (taken.has(`clip-${n}`)) n += 1;
    return `clip-${n}`;
  }
  if (!taken.has(base)) return base;
  let suffix = 2;
  while (taken.has(`${base}-${suffix}`)) suffix += 1;
  return `${base}-${suffix}`;
}

/** Validates a clip name against store and export rules (non-empty, path-safe, unique). */
export function validateClipName(name: string, existingNames: readonly string[], ignoreName?: string): string | null {
  const trimmed = name.trim();
  if (trimmed === '') return 'Give this clip a name.';
  // eslint-disable-next-line no-control-regex
  if (trimmed === '.' || trimmed === '..' || /[\\/:\u0000-\u001f]/.test(trimmed)) {
    return 'Clip names cannot use /, \\, :, control characters, or "." / "..".';
  }
  if (trimmed !== ignoreName && existingNames.some((existing) => existing.trim() === trimmed)) {
    return `A clip named "${trimmed}" already exists in this project.`;
  }
  return null;
}

export interface DisplayRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Computes the rendered image rectangle inside `container` under `object-fit: contain` /
 * SVG `preserveAspectRatio="xMidYMid meet"`.
 */
export function containedImageRect(container: DisplayRect, imageWidth: number, imageHeight: number): DisplayRect {
  if (container.width <= 0 || container.height <= 0 || imageWidth <= 0 || imageHeight <= 0) {
    return { left: container.left, top: container.top, width: 0, height: 0 };
  }
  const scale = Math.min(container.width / imageWidth, container.height / imageHeight);
  const width = imageWidth * scale;
  const height = imageHeight * scale;
  return {
    left: container.left + (container.width - width) / 2,
    top: container.top + (container.height - height) / 2,
    width,
    height,
  };
}

/**
 * Maps viewport pointer coordinates to native image pixels inside a letterboxed `object-fit: contain`
 * / `xMidYMid meet` overlay.
 */
export function clientToImagePoint(
  clientX: number,
  clientY: number,
  container: DisplayRect,
  imageWidth: number,
  imageHeight: number,
): { x: number; y: number } {
  const fitted = containedImageRect(container, imageWidth, imageHeight);
  if (fitted.width <= 0 || fitted.height <= 0) return { x: 0, y: 0 };
  return {
    x: ((clientX - fitted.left) / fitted.width) * imageWidth,
    y: ((clientY - fitted.top) / fitted.height) * imageHeight,
  };
}
