import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildSampleTurnaround } from '../../../../src/studio/turnaround/turnaroundSample';
import { inProcessPipelineClient, stubDemoFetch } from '../../../fixtures/pipeline-worker';
import { readPng } from '../../../fixtures/synthetic';

const sheet = readPng(path.resolve(__dirname, '../../../../public/demo/fox-turnaround.png'));

/** Figure boxes of fox-turnaround.png in sheet order, from the flood-fill oracle in slice-demo.test.ts. */
const SHEET_BOXES = [
  { x: 16, y: 74, w: 270, h: 533 },
  { x: 286, y: 70, w: 276, h: 538 },
  { x: 556, y: 68, w: 227, h: 540 },
  { x: 809, y: 70, w: 217, h: 537 },
  { x: 1077, y: 70, w: 211, h: 538 },
  { x: 1332, y: 69, w: 215, h: 539 },
  { x: 1579, y: 68, w: 218, h: 540 },
  { x: 1804, y: 72, w: 230, h: 536 },
];
const SHEET_LABELS = ['S', 'SE', 'E', 'NE', 'N', 'NW', 'W', 'SW'];

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('buildSampleTurnaround', () => {
  it('cuts the bundled sheet into eight views in N, NE, E, SE, S, SW, W, NW order', async () => {
    const { urls } = stubDemoFetch();
    const set = await buildSampleTurnaround({ createClient: inProcessPipelineClient });
    expect(urls).toEqual(['demo/manifest.json', 'demo/fox-turnaround.png']);
    expect(set.source).toMatchObject({ kind: 'sample', sampleId: 'fox-turnaround', sheetDirections: SHEET_LABELS });
    expect(set.views.map((view) => view.direction)).toEqual(['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW']);

    for (const view of set.views) {
      // The label the manifest gives the source figure must be the label the viewer shows.
      expect(SHEET_LABELS[view.sheetIndex]).toBe(view.direction);
      expect(view.sourceBox).toEqual(SHEET_BOXES[view.sheetIndex]);
      expect([view.image.width, view.image.height]).toEqual([set.cell.w, set.cell.h]);
    }
    expect(new Set(set.views.map((view) => view.hash)).size).toBe(8);
    // Shared cell, shared baseline, no view clipped.
    expect(set.cell.w % 16).toBe(0);
    expect(set.cell.h % 16).toBe(0);
    const feet = set.views.map((view) => view.bounds.y + view.bounds.h - 1);
    expect(new Set(feet)).toEqual(new Set([set.cell.h - 1]));
  });

  it('keeps every view at source scale with the figure pixels of its own sheet box', async () => {
    stubDemoFetch();
    const set = await buildSampleTurnaround({ createClient: inProcessPipelineClient });
    for (const view of set.views) {
      const box = view.sourceBox;
      expect([view.bounds.w, view.bounds.h]).toEqual([box.w, box.h]);
      let compared = 0;
      let differing = 0;
      for (let y = 0; y < box.h; y += 1) {
        for (let x = 0; x < box.w; x += 1) {
          const d = ((view.bounds.y + y) * view.image.width + view.bounds.x + x) * 4;
          if (view.image.data[d + 3]! < 16) continue;
          const s = ((box.y + y) * sheet.width + box.x + x) * 4;
          compared += 1;
          for (let c = 0; c < 4; c += 1) if (view.image.data[d + c] !== sheet.data[s + c]) differing += 1;
        }
      }
      expect(compared).toBeGreaterThan(20_000);
      expect(differing).toBe(0);
    }
  });

  it('fails honestly when the sample file is missing', async () => {
    const { fetchMock } = stubDemoFetch();
    const real = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation((input) =>
      String(input).endsWith('fox-turnaround.png') ? Promise.resolve(new Response('missing', { status: 404 })) : real(input),
    );
    await expect(buildSampleTurnaround({ createClient: inProcessPipelineClient })).rejects.toThrow('demo/fox-turnaround.png answered HTTP 404');
  });
});
