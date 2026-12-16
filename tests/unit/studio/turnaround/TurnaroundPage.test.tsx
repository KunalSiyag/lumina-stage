import { createHash } from 'node:crypto';
import { Blob as NodeBlob } from 'node:buffer';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { PNG } from 'pngjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../../src/shared/pipeline/workers', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../../../src/shared/pipeline/workers')>();
  const { inProcessPipelineClient: client } = await import('../../../fixtures/pipeline-worker');
  return { ...original, createPipelineClient: () => client() };
});
vi.mock('../../../../src/shared/export/workers', async () => {
  const { inProcessExportClient } = await import('../../../fixtures/export-worker');
  return { createExportClient: () => inProcessExportClient() };
});

import { resetAutomation } from '../../../../src/studio/automation';
import { TurnaroundPage } from '../../../../src/studio/pages/Turnaround';
import { resetExportClient } from '../../../../src/studio/sprite/exportClient';
import { resetTurnaround, turnaroundSnapshot } from '../../../../src/studio/turnaround/turnaroundStore';
import { stubDemoFetch } from '../../../fixtures/pipeline-worker';

type Snapshot = ReturnType<typeof turnaroundSnapshot>;
const studioTurnaround = () => (window as unknown as { __studio: { turnaround: Snapshot } }).__studio.turnaround;
const ORDER = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];

function captureDownloads() {
  const blobs = new Map<string, Blob>();
  const reads: Promise<{ name: string; bytes: Uint8Array }>[] = [];
  let seq = 0;
  vi.spyOn(URL, 'createObjectURL').mockImplementation((blob: Blob | MediaSource) => {
    const url = `blob:turnaround-${++seq}`;
    blobs.set(url, blob as Blob);
    return url;
  });
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    const blob = blobs.get(this.href);
    const name = this.download;
    if (blob) reads.push(blob.arrayBuffer().then((buffer) => ({ name, bytes: new Uint8Array(buffer) })));
  });
  return () => Promise.all(reads);
}

async function renderReady() {
  render(<TurnaroundPage />);
  await waitFor(() => expect(screen.getByTestId('turnaround-status')).toHaveAttribute('data-status', 'ready'), { timeout: 20_000 });
}

const label = () => screen.getByTestId('turnaround-direction').textContent;

beforeEach(() => {
  vi.stubGlobal('Blob', NodeBlob);
  resetAutomation();
  resetTurnaround();
  resetExportClient();
  stubDemoFetch();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});

afterEach(() => {
  resetTurnaround();
  resetExportClient();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('TurnaroundPage', () => {
  it('loads the bundled sample keyless and shows eight ordered direction chips starting at N', async () => {
    await renderReady();
    expect(label()).toBe('N');
    expect(screen.getByTestId('turnaround-directions')).toHaveAttribute('data-count', '8');
    for (const [index, direction] of ORDER.entries()) {
      expect(screen.getByTestId(`turnaround-dir-${direction}`)).toHaveAttribute('data-index', String(index));
    }
    expect(screen.getByTestId('turnaround-view')).toBeInTheDocument();
    const snap = studioTurnaround();
    expect(snap).toMatchObject({ status: 'ready', direction: 'N', index: 0, directions: ORDER, count: 8 });
    expect(snap.views.map((view) => view.direction)).toEqual(ORDER);
    expect(new Set(snap.views.map((view) => view.hash)).size).toBe(8);
  }, 30_000);

  it('moves exactly one step per button, key and wheel input, wrapping at both ends', async () => {
    const user = userEvent.setup();
    await renderReady();

    await user.click(screen.getByTestId('turnaround-prev'));
    expect(label()).toBe('NW');
    await user.click(screen.getByTestId('turnaround-next'));
    expect(label()).toBe('N');

    const key = (name: string) => {
      const event = new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true });
      act(() => {
        window.dispatchEvent(event);
      });
      return event;
    };
    expect(key('ArrowRight').defaultPrevented).toBe(true);
    expect(label()).toBe('NE');
    key('ArrowLeft');
    key('ArrowLeft');
    expect(label()).toBe('NW');
    key('ArrowRight');
    expect(label()).toBe('N');

    const stage = screen.getByTestId('turnaround-stage');
    act(() => {
      fireEvent.wheel(stage, { deltaY: 1200 });
    });
    expect(label()).toBe('NE');
    act(() => {
      fireEvent.wheel(stage, { deltaY: -100 });
      fireEvent.wheel(stage, { deltaY: -100 });
    });
    expect(label()).toBe('NW');

    const inputs = studioTurnaround().inputs.map(({ kind, delta, from, to }) => [kind, delta, from, to]);
    expect(inputs).toEqual([
      ['button', -1, 'N', 'NW'],
      ['button', 1, 'NW', 'N'],
      ['key', 1, 'N', 'NE'],
      ['key', -1, 'NE', 'N'],
      ['key', -1, 'N', 'NW'],
      ['key', 1, 'NW', 'N'],
      ['wheel', 1, 'N', 'NE'],
      ['wheel', -1, 'NE', 'N'],
      ['wheel', -1, 'N', 'NW'],
    ]);

    for (let i = 0; i < 8; i += 1) await user.click(screen.getByTestId('turnaround-next'));
    expect(label()).toBe('NW');
    await user.click(screen.getByTestId('turnaround-dir-S'));
    expect(studioTurnaround()).toMatchObject({ direction: 'S', index: 4 });
  }, 30_000);

  it('leaves arrow keys alone while typing in a field', async () => {
    render(<input data-testid="field" />);
    await renderReady();
    const event = new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true });
    act(() => {
      screen.getByTestId('field').dispatchEvent(event);
    });
    expect(event.defaultPrevented).toBe(false);
    expect(label()).toBe('N');
  }, 30_000);

  it.each([
    ['8x1', 8, 1],
    ['4x2', 4, 2],
  ] as const)('exports a %s PNG whose cells read N..NW and equal the viewer views', async (layout, columns, rows) => {
    const user = userEvent.setup();
    const downloads = captureDownloads();
    await renderReady();
    await user.click(screen.getByTestId(`turnaround-layout-${layout}`));
    await user.click(screen.getByTestId('turnaround-export'));
    await waitFor(() => expect(screen.getByTestId('turnaround-export-result')).toHaveAttribute('data-match', 'true'), { timeout: 20_000 });

    const [file] = await downloads();
    expect(file!.name).toBe(`fox-mechanic-turnaround-${layout}.png`);
    const png = PNG.sync.read(Buffer.from(file!.bytes));
    const snap = studioTurnaround();
    const cell = snap.cell!;
    expect([png.width, png.height]).toEqual([columns * cell.w, rows * cell.h]);

    // Cut the cells out of the downloaded bytes independently and hash their raw RGBA.
    const cellHashes = ORDER.map((_, index) => {
      const x0 = (index % columns) * cell.w;
      const y0 = Math.floor(index / columns) * cell.h;
      const hash = createHash('sha256');
      for (let y = 0; y < cell.h; y += 1) {
        const start = ((y0 + y) * png.width + x0) * 4;
        hash.update(png.data.subarray(start, start + cell.w * 4));
      }
      return hash.digest('hex');
    });
    expect(cellHashes).toEqual(snap.views.map((view) => view.hash));
    expect(snap.export.last).toMatchObject({ layout, columns, rows, width: png.width, height: png.height, cellsMatchViews: true });
    expect(snap.export.last!.cells.map((entry) => entry.direction)).toEqual(ORDER);
    expect(snap.export.last!.cells.map((entry) => entry.hash)).toEqual(cellHashes);
  }, 40_000);
});
