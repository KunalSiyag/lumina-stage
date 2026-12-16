import { Blob as NodeBlob } from 'node:buffer';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { PNG } from 'pngjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../../src/shared/pipeline/workers', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../../../src/shared/pipeline/workers')>();
  const { inProcessPipelineClient: client } = await import('../../../fixtures/pipeline-worker');
  return { ...original, createPipelineClient: () => client() };
});

import { resetAutomation } from '../../../../src/studio/automation';
import { TilesPage } from '../../../../src/studio/pages/Tiles';
import { resetExportClient } from '../../../../src/studio/sprite/exportClient';
import { resetTiles, useTiles } from '../../../../src/studio/tiles/tilesStore';
import { tilesSnapshot } from '../../../../src/studio/tiles/tilesAutomation';
import { stubDemoFetch } from '../../../fixtures/pipeline-worker';

type Snapshot = ReturnType<typeof tilesSnapshot>;
const studioTiles = () => (window as unknown as { __studio: { tiles: Snapshot } }).__studio.tiles;

function captureDownloads() {
  const blobs = new Map<string, Blob>();
  const reads: Promise<{ name: string; bytes: Uint8Array }>[] = [];
  let seq = 0;
  vi.spyOn(URL, 'createObjectURL').mockImplementation((blob: Blob | MediaSource) => {
    const url = `blob:tiles-${++seq}`;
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
  render(<TilesPage />);
  await waitFor(() => expect(screen.getByTestId('tiles-status')).toHaveAttribute('data-status', 'ready'), { timeout: 20_000 });
  await waitFor(() => expect(screen.getByTestId('tiles-composed')).toHaveAttribute('data-status', 'ready'), { timeout: 20_000 });
}

beforeEach(() => {
  vi.stubGlobal('Blob', NodeBlob);
  resetAutomation();
  resetTiles();
  resetExportClient();
  stubDemoFetch();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});

afterEach(() => {
  resetTiles();
  resetExportClient();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('TilesPage keyless sample flow', () => {
  it('loads the bundled cobblestone, measures both seam axes and composes the 16-tile corner set', async () => {
    await renderReady();

    expect(screen.getByTestId('tiles-material-kind')).toHaveTextContent('BUNDLED SAMPLE · NO KEY');
    expect(screen.getByTestId('tiles-material-name')).toHaveTextContent('Mossy Cobblestone');
    expect(screen.getByTestId('tiles-seam')).toHaveAttribute('data-pass', 'true');

    const snap = studioTiles();
    expect(snap.status).toBe('ready');
    expect(snap.material).toMatchObject({ source: 'sample', id: 'tile-cobble', width: 1024, height: 1024 });
    expect(snap.seam!.horizontal.ratio).toBeCloseTo(0.886, 2);
    expect(snap.seam!.vertical.ratio).toBeCloseTo(0.746, 2);
    expect(snap.seam!.seamless).toBe(true);
    expect(snap.composed).toMatchObject({
      layout: 'corner',
      tileSize: 32,
      tileCount: 16,
      columns: 4,
      rows: 4,
      sheetWidth: 128,
      sheetHeight: 128,
      image: 'tiles.png',
    });
    expect(snap.composed!.tiles).toHaveLength(16);
    expect(snap.composed!.tiles.map((tile) => tile.mask)).toEqual([
      0, 2, 8, 10,
      32, 34, 40, 42,
      128, 130, 136, 138,
      160, 162, 168, 170,
    ]);
    expect(snap.painter).toMatchObject({ cols: 20, rows: 12, tileSize: 32, cells: [], painted: 0, selectedTile: null });
    expect(snap.tileCount).toBe(16);
    expect(screen.getByTestId('tiles-tile-count')).toHaveTextContent('16');
    expect(screen.getByTestId('tiles-palette')).toHaveAttribute('data-count', '16');
  }, 30_000);

  it('switches to the 47-tile blob layout and to a larger tile size, recomposing both times', async () => {
    const user = userEvent.setup();
    await renderReady();

    await user.click(screen.getByTestId('tiles-layout-blob'));
    await waitFor(() => expect(screen.getByTestId('tiles-composed')).toHaveAttribute('data-tile-count', '47'), { timeout: 20_000 });
    let snap = studioTiles();
    expect(snap.composed).toMatchObject({ layout: 'blob', tileSize: 32, tileCount: 47, columns: 8, rows: 6, sheetWidth: 256, sheetHeight: 192 });
    expect(snap.composed!.tiles).toHaveLength(47);
    expect(snap.painter.cells).toEqual([]);

    await user.click(screen.getByTestId('tiles-tilesize-64'));
    await waitFor(() => expect(screen.getByTestId('tiles-composed')).toHaveAttribute('data-tile-size', '64'), { timeout: 20_000 });
    snap = studioTiles();
    expect(snap.composed).toMatchObject({ layout: 'blob', tileSize: 64, tileCount: 47, sheetWidth: 512, sheetHeight: 384 });

    await user.click(screen.getByTestId('tiles-layout-corner'));
    await waitFor(() => expect(screen.getByTestId('tiles-composed')).toHaveAttribute('data-tile-count', '16'), { timeout: 20_000 });
    snap = studioTiles();
    expect(snap.composed).toMatchObject({ layout: 'corner', tileSize: 64, sheetWidth: 256, sheetHeight: 256 });
  }, 40_000);

  it('selects a stamp, paints through the store and clears the grid', async () => {
    const user = userEvent.setup();
    await renderReady();

    await user.click(screen.getByTestId('tiles-tile-15'));
    expect(studioTiles().painter.selectedTile).toBe(15);
    expect(screen.getByTestId('tiles-tile-15')).toHaveAttribute('data-selected', 'true');
    expect(screen.getByTestId('tiles-tile-15')).toHaveAttribute('data-mask', '170');

    const store = useTiles.getState();
    act(() => {
      store.beginPaint({ x: 3 * 32 + 16, y: 2 * 32 + 16 });
      store.paintTo({ x: 6 * 32 + 16, y: 2 * 32 + 16 });
      store.endPaint();
    });

    const snap = studioTiles();
    expect(snap.painter.cells).toEqual([
      { x: 3, y: 2, tile: 15 },
      { x: 4, y: 2, tile: 15 },
      { x: 5, y: 2, tile: 15 },
      { x: 6, y: 2, tile: 15 },
    ]);
    expect(screen.getByTestId('tiles-painter-painted')).toHaveAttribute('data-painted', '4');

    await user.click(screen.getByTestId('tiles-tile-15'));
    expect(studioTiles().painter.selectedTile).toBe(null);
    await user.click(screen.getByTestId('tiles-painter-clear'));
    expect(studioTiles().painter.cells).toEqual([]);
  }, 30_000);
});

describe('TilesPage downloads', () => {
  it('delivers all six files with layout-correct contents and matching sibling references', async () => {
    const user = userEvent.setup();
    const downloads = captureDownloads();
    await renderReady();

    const order = [
      ['corner', 'png'],
      ['corner', 'tres'],
      ['corner', 'tsj'],
      ['blob', 'png'],
      ['blob', 'tres'],
      ['blob', 'tsj'],
    ] as const;
    for (const [layout, kind] of order) {
      await user.click(screen.getByTestId(`tiles-download-${layout}-${kind}`));
      await waitFor(
        () => expect(screen.getByTestId('tiles-export-result')).toHaveAttribute('data-kind', kind),
        { timeout: 30_000 },
      );
      expect(screen.getByTestId('tiles-export-result')).toHaveAttribute('data-layout', layout);
      expect(screen.getByTestId('tiles-export-result')).toHaveAttribute('data-verified', 'true');
    }

    const files = await downloads();
    expect(files).toHaveLength(6);
    const [cornerPng, cornerTres, cornerTsj, blobPng, blobTres, blobTsj] = files;
    expect(cornerPng!.name).toBe('tiles.png');
    expect(cornerTres!.name).toBe('tiles.tres');
    expect(cornerTsj!.name).toBe('tiles.tsj');
    expect(blobPng!.name).toBe('tiles.png');
    expect(blobTres!.name).toBe('tiles.tres');
    expect(blobTsj!.name).toBe('tiles.tsj');

    const cornerImage = PNG.sync.read(Buffer.from(cornerPng!.bytes));
    expect([cornerImage.width, cornerImage.height]).toEqual([128, 128]);
    const blobImage = PNG.sync.read(Buffer.from(blobPng!.bytes));
    expect([blobImage.width, blobImage.height]).toEqual([256, 192]);

    const cornerText = new TextDecoder().decode(cornerTres!.bytes);
    expect(cornerText.startsWith('[gd_resource type="TileSet" format=3]')).toBe(true);
    expect(cornerText).toContain('path="tiles.png"');
    expect(cornerText).toContain('terrain_set_0/mode = 1');
    expect(cornerText.match(/^\d+:\d+\/0 = 0$/gm)).toHaveLength(16);

    const blobText = new TextDecoder().decode(blobTres!.bytes);
    expect(blobText.startsWith('[gd_resource type="TileSet" format=3]')).toBe(true);
    expect(blobText).toContain('path="tiles.png"');
    expect(blobText).toContain('terrain_set_0/mode = 0');
    expect(blobText.match(/^\d+:\d+\/0 = 0$/gm)).toHaveLength(47);

    const cornerJson = JSON.parse(new TextDecoder().decode(cornerTsj!.bytes)) as Record<string, unknown> & {
      wangsets: { type: string; wangtiles: { tileid: number; wangid: number[] }[] }[];
    };
    expect(cornerJson.type).toBe('tileset');
    expect(cornerJson.image).toBe('tiles.png');
    expect(cornerJson.tilecount).toBe(16);
    expect(cornerJson.columns).toBe(4);
    expect(cornerJson.wangsets).toHaveLength(1);
    expect(cornerJson.wangsets[0]!.type).toBe('corner');
    expect(cornerJson.wangsets[0]!.wangtiles).toHaveLength(16);
    expect(cornerJson.wangsets[0]!.wangtiles.every((tile) => tile.wangid.length === 8)).toBe(true);

    const blobJson = JSON.parse(new TextDecoder().decode(blobTsj!.bytes)) as Record<string, unknown> & {
      wangsets: { type: string; wangtiles: { tileid: number; wangid: number[] }[] }[];
    };
    expect(blobJson.tilecount).toBe(48);
    expect(blobJson.wangsets[0]!.type).toBe('mixed');
    expect(blobJson.wangsets[0]!.wangtiles).toHaveLength(47);

    const snap = studioTiles();
    expect(snap.export.count).toBe(6);
    expect(snap.export.records.map((record) => [record.layout, record.kind, record.name, record.verified])).toEqual([
      ['corner', 'png', 'tiles.png', true],
      ['corner', 'tres', 'tiles.tres', true],
      ['corner', 'tsj', 'tiles.tsj', true],
      ['blob', 'png', 'tiles.png', true],
      ['blob', 'tres', 'tiles.tres', true],
      ['blob', 'tsj', 'tiles.tsj', true],
    ]);
  }, 90_000);
});
