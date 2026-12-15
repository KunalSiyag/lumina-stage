import { describe, expect, it } from 'vitest';
import {
  boxFromDrag,
  boxesEqual,
  clampBox,
  clientToImagePoint,
  containedImageRect,
  createDefaultBox,
  deleteBoxAt,
  moveBox,
  reorderBoxes,
  resizeBox,
  suggestClipName,
  updateBoxField,
  validateClipName,
} from '../../../../src/studio/sprite/boxOps';

describe('boxOps pure box editing helpers', () => {
  it('clamps boxes to whole integers inside the image', () => {
    expect(clampBox({ x: -10.4, y: -5, w: 0, h: 300 }, 100, 80)).toEqual({ x: 0, y: 0, w: 1, h: 80 });
    expect(clampBox({ x: 95, y: 70, w: 30, h: 20 }, 100, 80)).toEqual({ x: 70, y: 60, w: 30, h: 20 });
  });

  it('creates a valid default box inside the image whether empty or populated', () => {
    const first = createDefaultBox([], 1024, 256);
    expect(first.x).toBeGreaterThanOrEqual(0);
    expect(first.y).toBeGreaterThanOrEqual(0);
    expect(first.w).toBeGreaterThanOrEqual(1);
    expect(first.h).toBeGreaterThanOrEqual(1);
    expect(first.x + first.w).toBeLessThanOrEqual(1024);
    expect(first.y + first.h).toBeLessThanOrEqual(256);

    const existing = [
      { x: 10, y: 20, w: 100, h: 200 },
      { x: 150, y: 20, w: 100, h: 200 },
    ];
    const next = createDefaultBox(existing, 1024, 256);
    expect([next.x, next.y, next.w, next.h].every(Number.isInteger)).toBe(true);
    expect(next.x + next.w).toBeLessThanOrEqual(1024);
    expect(next.y + next.h).toBeLessThanOrEqual(256);
    expect(next.x).toBeGreaterThanOrEqual(250);
  });

  it('moves a box by integer deltas while preserving size and clamping inside bounds', () => {
    const start = { x: 100, y: 20, w: 80, h: 120 };
    expect(moveBox(start, 25, -10, 400, 200)).toEqual({ x: 125, y: 10, w: 80, h: 120 });
    expect(moveBox(start, -500, -500, 400, 200)).toEqual({ x: 0, y: 0, w: 80, h: 120 });
    expect(moveBox(start, 500, 500, 400, 200)).toEqual({ x: 320, y: 80, w: 80, h: 120 });
  });

  it('resizes from every handle without inverting or leaving the image', () => {
    const box = { x: 100, y: 50, w: 100, h: 80 };
    expect(resizeBox(box, 'e', 30, 0, 400, 200)).toEqual({ x: 100, y: 50, w: 130, h: 80 });
    expect(resizeBox(box, 'w', 20, 0, 400, 200)).toEqual({ x: 120, y: 50, w: 80, h: 80 });
    expect(resizeBox(box, 's', 0, 40, 400, 200)).toEqual({ x: 100, y: 50, w: 100, h: 120 });
    expect(resizeBox(box, 'n', 0, -20, 400, 200)).toEqual({ x: 100, y: 30, w: 100, h: 100 });
    expect(resizeBox(box, 'nw', -150, -100, 400, 200)).toEqual({ x: 0, y: 0, w: 200, h: 130 });
    expect(resizeBox(box, 'se', 500, 500, 400, 200)).toEqual({ x: 100, y: 50, w: 300, h: 150 });
    // Cannot collapse below 1x1
    expect(resizeBox(box, 'w', 500, 0, 400, 200)).toEqual({ x: 199, y: 50, w: 1, h: 80 });
    expect(resizeBox(box, 'n', 0, 500, 400, 200)).toEqual({ x: 100, y: 129, w: 100, h: 1 });
    expect(resizeBox(box, 'ne', -200, 200, 400, 200)).toEqual({ x: 100, y: 129, w: 1, h: 1 });
    expect(resizeBox(box, 'sw', 200, -200, 400, 200)).toEqual({ x: 199, y: 50, w: 1, h: 1 });
  });

  it('draws a box from drag coordinates in any direction and clamps inside image', () => {
    expect(boxFromDrag(250, 200, 100, 40, 1024, 256)).toEqual({ x: 100, y: 40, w: 150, h: 160 });
    expect(boxFromDrag(-20, -10, 50, 60, 1024, 256)).toEqual({ x: 0, y: 0, w: 50, h: 60 });
    expect(boxFromDrag(100, 100, 100, 100, 1024, 256)).toEqual({ x: 100, y: 100, w: 1, h: 1 });
  });

  it('supports numeric field editing, deletion, reordering and equality checks', () => {
    const boxes = [
      { x: 0, y: 0, w: 100, h: 100 },
      { x: 100, y: 0, w: 100, h: 100 },
      { x: 200, y: 0, w: 100, h: 100 },
    ];
    const edited = updateBoxField(boxes, 1, { x: 120, w: 80 });
    expect(edited[1]).toEqual({ x: 120, y: 0, w: 80, h: 100 });
    expect(boxes[1]).toEqual({ x: 100, y: 0, w: 100, h: 100 });

    const reordered = reorderBoxes(boxes, 2, 0);
    expect(reordered.map((b) => b.x)).toEqual([200, 0, 100]);

    const removed = deleteBoxAt(reordered, 1);
    expect(removed.map((b) => b.x)).toEqual([200, 100]);

    expect(boxesEqual(boxes, boxes.map((b) => ({ ...b })))).toBe(true);
    expect(boxesEqual(boxes, reordered)).toBe(false);
  });

  it('suggests and validates export-safe unique clip names', () => {
    expect(suggestClipName('Fox idle strip', [])).toBe('idle');
    expect(suggestClipName('Fox walk strip', ['idle'])).toBe('walk');
    expect(suggestClipName('strip-touching.png', [])).toBe('strip-touching');
    expect(suggestClipName('strip-touching.png', ['strip-touching'])).toBe('strip-touching-2');
    expect(suggestClipName('   ', [])).toBe('clip-1');

    expect(validateClipName('idle', [])).toBeNull();
    expect(validateClipName('', [])).toMatch(/name/i);
    expect(validateClipName('bad/name', [])).toMatch(/cannot use/i);
    expect(validateClipName('..', [])).toMatch(/cannot use/i);
    expect(validateClipName('idle', ['idle'])).toMatch(/already exists/i);
    expect(validateClipName('idle', ['idle'], 'idle')).toBeNull();
  });

  it('maps pointer coordinates accurately through letterboxed object-fit: contain rectangles', () => {
    // Aspect-matched: no letterboxing
    const exact = { left: 10, top: 20, width: 512, height: 128 };
    expect(containedImageRect(exact, 1024, 256)).toEqual(exact);
    expect(clientToImagePoint(138, 84, exact, 1024, 256)).toEqual({ x: 256, y: 128 });

    // Horizontal letterboxing (square 512x512 inside 800x256 46vh-limited box -> fitted x in [272, 528])
    const horiz = { left: 0, top: 0, width: 800, height: 256 };
    expect(containedImageRect(horiz, 512, 512)).toEqual({ left: 272, top: 0, width: 256, height: 256 });
    expect(clientToImagePoint(272, 0, horiz, 512, 512)).toEqual({ x: 0, y: 0 });
    expect(clientToImagePoint(528, 256, horiz, 512, 512)).toEqual({ x: 512, y: 512 });
    expect(clientToImagePoint(400, 128, horiz, 512, 512)).toEqual({ x: 256, y: 256 });

    // Horizontal letterboxing (tall 256x512 inside 800x256 -> fitted x in [336, 464], width 128)
    expect(containedImageRect(horiz, 256, 512)).toEqual({ left: 336, top: 0, width: 128, height: 256 });
    expect(clientToImagePoint(336 + 32, 64, horiz, 256, 512)).toEqual({ x: 64, y: 128 });

    // Vertical letterboxing (wide 1024x256 inside 400x400 -> fitted y in [150, 250])
    const vert = { left: 0, top: 0, width: 400, height: 400 };
    expect(containedImageRect(vert, 1024, 256)).toEqual({ left: 0, top: 150, width: 400, height: 100 });
    expect(clientToImagePoint(200, 200, vert, 1024, 256)).toEqual({ x: 512, y: 128 });

    // Degenerate container
    expect(clientToImagePoint(50, 50, { left: 0, top: 0, width: 0, height: 100 }, 512, 512)).toEqual({ x: 0, y: 0 });
  });
});
