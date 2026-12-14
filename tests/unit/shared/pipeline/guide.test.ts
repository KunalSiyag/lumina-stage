import { PNG } from 'pngjs';
import { describe, expect, it } from 'vitest';
import { encodePng } from '../../../../src/shared/export/png';
import { GUIDE_COLORS, GUIDE_WIDTH, drawLayoutGuide } from '../../../../src/shared/pipeline/guide';
import { handleRequest } from '../../../../src/shared/pipeline/workers/handlers';
import type { WorkerResponse } from '../../../../src/shared/pipeline/workers/protocol';
import { getPixel, blank, fillRect } from '../../../fixtures/synthetic';

const same = (a: readonly number[], b: readonly number[]) => a.every((v, i) => v === b[i]);

describe('layout guide', () => {
  it.each([
    [4, '4:1', 512],
    [5, '8:1', 256],
    [6, '8:1', 256],
    [7, '8:1', 256],
    [8, '8:1', 256],
  ])('%i frames: a %s image of %i rows with that many cells', (count, ratio, height) => {
    const guide = drawLayoutGuide(count);
    expect(guide.aspectRatio).toBe(ratio);
    expect(guide.image.width).toBe(GUIDE_WIDTH);
    expect(guide.image.height).toBe(height);
    expect(guide.image.width / guide.image.height).toBe(ratio === '4:1' ? 4 : 8);
    expect(guide.cells).toHaveLength(count);
    expect(guide.dividerXs).toHaveLength(count - 1);
  });

  it('cells tile the width exactly, in order, and are equal to within one pixel', () => {
    for (const count of [4, 5, 6, 7, 8]) {
      const { cells, image } = drawLayoutGuide(count);
      expect(cells[0]!.x).toBe(0);
      cells.forEach((cell, i) => {
        if (i > 0) expect(cell.x).toBe(cells[i - 1]!.x + cells[i - 1]!.w);
        expect(cell.y).toBe(0);
        expect(cell.h).toBe(image.height);
      });
      expect(cells.at(-1)!.x + cells.at(-1)!.w).toBe(image.width);
      const widths = cells.map((cell) => cell.w);
      expect(Math.max(...widths) - Math.min(...widths)).toBeLessThanOrEqual(1);
    }
    expect(drawLayoutGuide(4).cells.map((c) => c.w)).toEqual([512, 512, 512, 512]);
    expect(drawLayoutGuide(8).cells.map((c) => c.w)).toEqual([256, 256, 256, 256, 256, 256, 256, 256]);
  });

  it('is fully opaque: it is a drawing of a layout, never a character', () => {
    const { image } = drawLayoutGuide(6);
    for (let i = 3; i < image.data.length; i += 4) expect(image.data[i]).toBe(255);
  });

  it('draws exactly one ground line across every cell, found by scanning the pixels', () => {
    for (const count of [4, 8]) {
      const guide = drawLayoutGuide(count);
      const rows: number[] = [];
      for (let y = 0; y < guide.image.height; y += 1) {
        const lit = Array.from({ length: guide.image.width }, (_, x) => same(getPixel(guide.image, x, y), GUIDE_COLORS.ground)).filter(Boolean).length;
        if (lit === guide.image.width) rows.push(y);
        else expect(lit).toBe(0);
      }
      expect(rows).toEqual(Array.from({ length: guide.groundWidth }, (_, i) => guide.groundY + i));
      expect(guide.groundY).toBeGreaterThan(guide.image.height / 2);
      expect(guide.groundY + guide.groundWidth).toBeLessThan(guide.image.height);
    }
  });

  it('draws a divider column at every boundary and nowhere else, and alternates the cell tint', () => {
    const guide = drawLayoutGuide(5);
    const { image, cells } = guide;
    const topRow = 2;
    const dividerColumns: number[] = [];
    for (let x = 0; x < image.width; x += 1) if (same(getPixel(image, x, topRow), GUIDE_COLORS.divider)) dividerColumns.push(x);
    const expected = guide.dividerXs.flatMap((x) => Array.from({ length: guide.dividerWidth }, (_, i) => x - guide.dividerWidth / 2 + i));
    expect(dividerColumns).toEqual(expected);
    cells.forEach((cell, i) => {
      const probe = getPixel(image, cell.x + Math.floor(cell.w / 2), topRow);
      expect(probe).toEqual([...(i % 2 === 0 ? GUIDE_COLORS.cellA : GUIDE_COLORS.cellB)]);
    });
  });

  it('is deterministic', () => {
    expect(Buffer.from(drawLayoutGuide(4).image.data).equals(Buffer.from(drawLayoutGuide(4).image.data))).toBe(true);
  });

  it('refuses a count outside 4 to 8', () => {
    for (const bad of [3, 9, 4.5, 0, Number.NaN]) expect(() => drawLayoutGuide(bad)).toThrow(RangeError);
  });
});

describe('worker ops for strip requests', () => {
  it('layoutGuide answers with the same guide and hands its pixels back by transfer', async () => {
    const { response, transfer } = await handleRequest({ id: 1, op: 'layoutGuide', payload: { frameCount: 4 } });
    expect(response.ok).toBe(true);
    const got = (response as Extract<WorkerResponse, { ok: true }>).result as ReturnType<typeof drawLayoutGuide>;
    const direct = drawLayoutGuide(4);
    expect(got.cells).toEqual(direct.cells);
    expect(got.groundY).toBe(direct.groundY);
    expect(Buffer.from(got.image.data).equals(Buffer.from(direct.image.data))).toBe(true);
    expect(transfer).toEqual([got.image.data.buffer]);
  });

  it('layoutGuide reports a bad count as an error response instead of throwing', async () => {
    const { response } = await handleRequest({ id: 2, op: 'layoutGuide', payload: { frameCount: 2 } });
    expect(response).toMatchObject({ id: 2, ok: false, error: { name: 'RangeError' } });
  });

  it('encodePng is lossless: pngjs decodes the same RGBA, including the colour of transparent pixels', async () => {
    const image = blank(9, 7);
    fillRect(image, 1, 1, 4, 4, [200, 60, 40, 255]);
    fillRect(image, 5, 2, 2, 2, [10, 220, 90, 128]);
    image.data.set([12, 34, 56, 0], 0);
    const { response, transfer } = await handleRequest({ id: 3, op: 'encodePng', payload: { image } });
    expect(response.ok).toBe(true);
    const { bytes } = (response as Extract<WorkerResponse, { ok: true }>).result as { bytes: Uint8Array };
    expect(transfer).toEqual([bytes.buffer]);
    expect([...bytes.slice(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const decoded = PNG.sync.read(Buffer.from(bytes));
    expect([decoded.width, decoded.height]).toEqual([9, 7]);
    expect(Buffer.from(decoded.data).equals(Buffer.from(image.data))).toBe(true);
    expect(Buffer.from(encodePng(image)).equals(Buffer.from(bytes))).toBe(true);
  });
});
