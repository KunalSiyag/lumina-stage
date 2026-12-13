import { describe, expect, it } from 'vitest';
import type { Box, RgbaImage } from '../../../../src/shared/image/rgba';
import {
  defaultJoinDistance,
  defaultSpeckArea,
  extractFrames,
  resolveBoxes,
  sliceFrames,
  sliceStrip,
  validateBoxes,
} from '../../../../src/shared/pipeline/slice';
import { blank, fillRect, getPixel, setPixel } from '../../../fixtures/synthetic';

const INK = [200, 60, 40, 255] as const;

describe('VAL-SPRITE-005 fixture 1: uneven spacing, detached parts merge, alpha 15 vs 16', () => {
  function build(): RgbaImage {
    const image = blank(500, 120);
    // F1 with a detached part 8 empty columns to its right.
    fillRect(image, 10, 20, 40, 80, INK);
    fillRect(image, 58, 50, 8, 8, INK);
    // F2 with a detached part 6 empty rows above it.
    fillRect(image, 120, 12, 60, 88, INK);
    fillRect(image, 124, 2, 8, 4, INK);
    // F3: an alpha-16 column is content (box starts at 249); an alpha-15 column is not (x=248 stays outside).
    fillRect(image, 250, 30, 30, 70, INK);
    fillRect(image, 249, 30, 1, 70, [200, 60, 40, 16]);
    fillRect(image, 248, 30, 1, 70, [200, 60, 40, 15]);
    fillRect(image, 288, 20, 6, 8, INK);
    // F4 with a 16-pixel part (exactly the speck limit, so it is a part) 6 columns to its left.
    fillRect(image, 380, 40, 80, 60, INK);
    fillRect(image, 370, 60, 4, 4, INK);
    // Specks: a lone pixel and a 15-pixel island, both far from every figure.
    setPixel(image, 330, 10, INK);
    fillRect(image, 200, 60, 3, 5, INK);
    return image;
  }

  const expected: Box[] = [
    { x: 10, y: 20, w: 56, h: 80 },
    { x: 120, y: 2, w: 60, h: 98 },
    { x: 249, y: 20, w: 45, h: 80 },
    { x: 370, y: 40, w: 90, h: 60 },
  ];

  it('returns exactly the hand-computed boxes in reading order with default options', () => {
    const result = sliceStrip(build(), { requested: 4 });
    expect(result.boxes).toEqual(expected);
    expect(result).toMatchObject({ requested: 4, found: 4, status: 'match', rows: 1, specksDropped: 2, partsMerged: 4, strays: 0 });
    expect(result.joinDistance).toBe(10);
  });

  it('gives the same boxes for the same pixels on repeated runs', () => {
    const image = build();
    expect(sliceStrip(image, { requested: 4 })).toEqual(sliceStrip(image, { requested: 4 }));
  });

  it('does not change the input image', () => {
    const image = build();
    const copy = new Uint8ClampedArray(image.data);
    sliceStrip(image, { requested: 4 });
    expect(image.data).toEqual(copy);
  });

  it('a join distance of 5 leaves the 8-pixel and 6-pixel parts as their own boxes', () => {
    const result = sliceStrip(build(), { requested: 4, joinDistance: 5 });
    expect(result.found).toBeGreaterThan(4);
    expect(result.strays).toBe(result.found - 4);
    expect(result.status).toBe('mismatch');
  });
});

describe('VAL-SPRITE-005 fixture 2: two rows read left-to-right, then top-to-bottom', () => {
  function build(): RgbaImage {
    const image = blank(300, 200);
    // Row 2 is drawn first, and its first figure starts further left than row 1's.
    fillRect(image, 5, 115, 40, 75, INK);
    fillRect(image, 90, 110, 50, 80, INK);
    fillRect(image, 180, 120, 60, 70, INK);
    fillRect(image, 20, 10, 40, 70, INK);
    fillRect(image, 100, 14, 60, 66, INK);
    fillRect(image, 220, 8, 40, 72, INK);
    return image;
  }

  it('orders rows top to bottom and each row left to right', () => {
    const result = sliceStrip(build(), { requested: 6 });
    expect(result.boxes).toEqual([
      { x: 20, y: 10, w: 40, h: 70 },
      { x: 100, y: 14, w: 60, h: 66 },
      { x: 220, y: 8, w: 40, h: 72 },
      { x: 5, y: 115, w: 40, h: 75 },
      { x: 90, y: 110, w: 50, h: 80 },
      { x: 180, y: 120, w: 60, h: 70 },
    ]);
    expect(result).toMatchObject({ found: 6, status: 'match', rows: 2 });
  });

  it('keeps a single row together when figure heights differ a lot', () => {
    const image = blank(300, 200);
    fillRect(image, 10, 100, 40, 80, INK);
    fillRect(image, 100, 20, 40, 90, INK);
    fillRect(image, 190, 120, 40, 60, INK);
    const result = sliceStrip(image, {});
    expect(result.rows).toBe(1);
    expect(result.boxes.map((b) => b.x)).toEqual([10, 100, 190]);
  });
});

describe('VAL-SPRITE-005 fixture 3: requested 6, found 5', () => {
  function build(): RgbaImage {
    const image = blank(400, 60);
    fillRect(image, 8, 10, 40, 40, INK);
    fillRect(image, 70, 6, 60, 44, INK);
    fillRect(image, 160, 20, 30, 30, INK);
    fillRect(image, 230, 4, 80, 46, INK);
    fillRect(image, 340, 12, 42, 38, INK);
    return image;
  }

  it('returns the five real boxes and an explicit mismatch, inventing and dropping nothing', () => {
    const result = sliceStrip(build(), { requested: 6 });
    expect(result.boxes).toEqual([
      { x: 8, y: 10, w: 40, h: 40 },
      { x: 70, y: 6, w: 60, h: 44 },
      { x: 160, y: 20, w: 30, h: 30 },
      { x: 230, y: 4, w: 80, h: 46 },
      { x: 340, y: 12, w: 42, h: 38 },
    ]);
    expect(result.requested).toBe(6);
    expect(result.found).toBe(5);
    expect(result.status).toBe('mismatch');
    expect(result.message).toBe('requested 6, found 5');
    expect(result.specksDropped).toBe(0);
    expect(result.strays).toBe(0);
  });

  it('is a match when the count agrees and when no count is requested', () => {
    expect(sliceStrip(build(), { requested: 5 })).toMatchObject({ status: 'match', message: 'found 5' });
    expect(sliceStrip(build())).toMatchObject({ requested: null, status: 'match' });
  });

  it('asking for fewer than found is a mismatch as well, with all boxes kept', () => {
    const result = sliceStrip(build(), { requested: 4 });
    expect(result.found).toBe(5);
    expect(result.status).toBe('mismatch');
    expect(result.message).toBe('requested 4, found 5');
  });
});

describe('classification rules', () => {
  it('an image with no content is empty', () => {
    const result = sliceStrip(blank(40, 40), { requested: 4 });
    expect(result).toMatchObject({ boxes: [], found: 0, status: 'empty', message: 'requested 4, found 0' });
  });

  it('alpha 15 everywhere is still empty; alpha 16 is a figure', () => {
    const faint = blank(30, 30);
    fillRect(faint, 5, 5, 10, 10, [1, 2, 3, 15]);
    expect(sliceStrip(faint).found).toBe(0);
    const solid = blank(30, 30);
    fillRect(solid, 5, 5, 10, 10, [1, 2, 3, 16]);
    expect(sliceStrip(solid).boxes).toEqual([{ x: 5, y: 5, w: 10, h: 10 }]);
  });

  it('uses 8-connectivity: a diagonal chain is one figure', () => {
    const image = blank(40, 40);
    for (let i = 0; i < 20; i += 1) fillRect(image, 5 + i, 5 + i, 1, 1, INK);
    expect(sliceStrip(image, { speckArea: 1 }).boxes).toEqual([{ x: 5, y: 5, w: 20, h: 20 }]);
  });

  it('default limits: join distance is 2% of the width and speck area max(16, 0.01% of the pixels)', () => {
    expect(defaultJoinDistance(2048)).toBe(41);
    expect(defaultJoinDistance(100)).toBe(2);
    expect(defaultSpeckArea(2048, 683)).toBeCloseTo(139.8784, 3);
    expect(defaultSpeckArea(100, 100)).toBe(16);
  });

  it('a speck is dropped even when it sits next to a figure, and the figure box does not grow', () => {
    const image = blank(200, 100);
    fillRect(image, 50, 20, 60, 60, INK);
    setPixel(image, 118, 40, INK);
    const result = sliceStrip(image);
    expect(result.boxes).toEqual([{ x: 50, y: 20, w: 60, h: 60 }]);
    expect(result.specksDropped).toBe(1);
  });

  it('a part at exactly the join distance merges, one pixel further does not', () => {
    const make = (partX: number): RgbaImage => {
      const image = blank(300, 100);
      fillRect(image, 20, 20, 60, 60, INK);
      fillRect(image, partX, 40, 8, 8, INK);
      return image;
    };
    // The part's first column is partX; the figure ends at x=79, so the empty gap is partX - 80.
    const merged = sliceStrip(make(90), { joinDistance: 10 });
    expect(merged.boxes).toEqual([{ x: 20, y: 20, w: 78, h: 60 }]);
    expect(merged.partsMerged).toBe(1);
    const apart = sliceStrip(make(91), { joinDistance: 10 });
    expect(apart.found).toBe(2);
    expect(apart.strays).toBe(1);
    expect(apart.partsMerged).toBe(0);
    expect(apart.boxes[1]).toEqual({ x: 91, y: 40, w: 8, h: 8 });
  });

  it('merges a chain of parts, each within reach of the one before it', () => {
    const image = blank(300, 100);
    fillRect(image, 20, 20, 60, 60, INK);
    fillRect(image, 88, 40, 8, 8, INK);
    fillRect(image, 104, 40, 8, 8, INK);
    const result = sliceStrip(image, { joinDistance: 10 });
    expect(result.boxes).toEqual([{ x: 20, y: 20, w: 92, h: 60 }]);
    expect(result.partsMerged).toBe(2);
  });

  it('a big detached piece is a figure of its own, never merged', () => {
    const image = blank(300, 100);
    fillRect(image, 20, 20, 60, 60, INK);
    fillRect(image, 84, 30, 40, 40, INK);
    expect(sliceStrip(image, { joinDistance: 10 }).found).toBe(2);
  });
});

describe('figures with overlapping or touching bounding boxes', () => {
  /** Two diagonal slabs: their boxes overlap in x and y, yet no pixel of one is next to the other. */
  function build(): RgbaImage {
    const image = blank(100, 60);
    for (let i = 0; i < 30; i += 1) {
      fillRect(image, 10 + i, 10 + i, 12, 1, INK);
      fillRect(image, 26 + i + 8, 10 + i, 12, 1, INK);
    }
    return image;
  }

  it('keeps them as two boxes even though the boxes intersect', () => {
    const result = sliceStrip(build(), { requested: 2, joinDistance: 3 });
    expect(result.found).toBe(2);
    const [a, b] = result.boxes as [Box, Box];
    expect(b.x < a.x + a.w).toBe(true);
    expect(result.status).toBe('match');
  });

  it('a part between two figures joins the nearer one', () => {
    const image = blank(200, 100);
    fillRect(image, 10, 20, 50, 60, INK);
    fillRect(image, 100, 20, 50, 60, INK);
    fillRect(image, 84, 40, 6, 6, INK);
    // Both figures are within reach (gap 24 on the left, 10 on the right); the nearer one wins.
    const result = sliceStrip(image, { joinDistance: 30 });
    expect(result.boxes).toEqual([
      { x: 10, y: 20, w: 50, h: 60 },
      { x: 84, y: 20, w: 66, h: 60 },
    ]);
  });

  it('frames cut from automatic boxes drop the neighbour pixels inside the overlap', () => {
    const image = build();
    const { result, frames } = sliceFrames(image, { requested: 2, joinDistance: 3 });
    expect(frames).toHaveLength(2);
    result.boxes.forEach((box, index) => {
      const own = frames[index]!;
      expect([own.width, own.height]).toEqual([box.w, box.h]);
    });
    // Every content pixel of frame 0 comes from figure A (left slab): its row i spans x=10+i..21+i.
    const a = frames[0]!;
    const boxA = result.boxes[0]!;
    for (let y = 0; y < a.height; y += 1) {
      for (let x = 0; x < a.width; x += 1) {
        const alpha = getPixel(a, x, y)[3];
        const sx = boxA.x + x;
        const sy = boxA.y + y;
        const inA = sx >= 10 + (sy - 10) && sx < 22 + (sy - 10);
        expect(alpha === 255).toBe(inA);
      }
    }
  });
});

describe('manual boxes', () => {
  const auto: Box[] = [
    { x: 0, y: 0, w: 10, h: 10 },
    { x: 20, y: 0, w: 10, h: 10 },
  ];

  it('replace the automatic boxes verbatim, order included', () => {
    const manual: Box[] = [
      { x: 40, y: 3, w: 7, h: 9 },
      { x: 2, y: 1, w: 5, h: 5 },
      { x: 21, y: 0, w: 4, h: 4 },
    ];
    const resolved = resolveBoxes(auto, manual);
    expect(resolved).toEqual(manual);
    expect(resolved).not.toBe(manual);
    expect(resolveBoxes(auto, null)).toEqual(auto);
    expect(resolveBoxes(auto, [])).toEqual([]);
  });

  it('extractFrames crops in the given order, byte for byte, partial alpha included', () => {
    const image = blank(40, 20);
    for (let i = 0; i < 40 * 20; i += 1) image.data.set([i % 256, (i * 3) % 256, (i * 7) % 256, (i * 11) % 256], i * 4);
    const boxes: Box[] = [
      { x: 30, y: 5, w: 6, h: 4 },
      { x: 2, y: 1, w: 3, h: 3 },
    ];
    const frames = extractFrames(image, boxes);
    expect(frames).toHaveLength(2);
    boxes.forEach((box, f) => {
      for (let y = 0; y < box.h; y += 1) {
        for (let x = 0; x < box.w; x += 1) {
          expect(getPixel(frames[f]!, x, y)).toEqual(getPixel(image, box.x + x, box.y + y));
        }
      }
    });
  });

  it('validateBoxes flags fractional, empty and out-of-image boxes by index', () => {
    const issues = validateBoxes(
      [
        { x: 0, y: 0, w: 10, h: 10 },
        { x: 1.5, y: 0, w: 4, h: 4 },
        { x: 5, y: 5, w: 0, h: 4 },
        { x: 95, y: 0, w: 10, h: 10 },
        { x: -1, y: 0, w: 4, h: 4 },
      ],
      100,
      50,
    );
    expect(issues.map((issue) => issue.index)).toEqual([1, 2, 3, 4]);
    expect(validateBoxes([{ x: 90, y: 40, w: 10, h: 10 }], 100, 50)).toEqual([]);
  });

  it('extractFrames refuses a box that leaves the image', () => {
    expect(() => extractFrames(blank(10, 10), [{ x: 5, y: 5, w: 10, h: 2 }])).toThrow(RangeError);
  });
});
