import fs from 'node:fs';
import path from 'node:path';
import { PNG as PngJs } from 'pngjs';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../../src/shared/pipeline/workers', async () => {
  const { inProcessPipelineClient } = await import('../../../fixtures/pipeline-worker');
  return { createPipelineClient: () => inProcessPipelineClient() };
});

vi.mock('../../../../src/shared/export/workers', async () => {
  const { inProcessExportClient } = await import('../../../fixtures/export-worker');
  return { createExportClient: () => inProcessExportClient() };
});

import { App } from '../../../../src/studio/App';
import { registerShellAutomation } from '../../../../src/studio/shell';
import { useSprite } from '../../../../src/studio/sprite/spriteStore';
import { resetStudio } from '../helpers';
import { installDownloadCapture, type CapturedDownload } from '../photo/helpers';
import { stubFetch } from './wizardHelpers';

type PixelAutomation = {
  status: string;
  busy: string | null;
  source: { kind: string; label: string; fileName: string | null; frameCount: number; width: number; height: number } | null;
  grid: {
    x: number;
    y: number;
    source: string;
    manual: number | null;
    detection: { x: number; y: number; confidence: number; reliable: boolean; frameCount: number } | null;
    lowConfidence: boolean;
  };
  palette: { mode: string; size: number | null; source: string | null; name: string | null; colors: [number, number, number][] | null };
  dither: { mode: string; strength: number };
  output: { frameCount: number; width: number; height: number; previewFrameIndex: number; previewZoom: number } | null;
  export: { busy: boolean; error: string | null; lastExport: { name: string; width: number; height: number; columns: number; rows: number; frameCount: number } | null; downloadCount: number };
};

type Studio = { pixel: PixelAutomation; sprite: { step: string } };

const studio = () => (window as unknown as { __studio: Studio }).__studio;
const pixel = () => studio().pixel;

const UPLOADS = path.resolve(__dirname, '../../../fixtures/upload');

function noiseFile(): File {
  return new File([new Uint8Array(fs.readFileSync(path.join(UPLOADS, 'noise-256.png')))], 'noise-256.png', { type: 'image/png' });
}

function brokenFile(): File {
  return new File([new Uint8Array([1, 2, 3, 4])], 'broken.png', { type: 'image/png' });
}

/** putImageData recorder so tests can verify the exact native bytes painted onto the preview canvas. */
function installCanvasRecorder() {
  const painted = new Map<HTMLCanvasElement, ImageData[]>();
  if (typeof ImageData === 'undefined') {
    vi.stubGlobal(
      'ImageData',
      class {
        constructor(
          readonly data: Uint8ClampedArray,
          readonly width: number,
          readonly height: number,
        ) {}
      },
    );
  }
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    return {
      putImageData: (img: ImageData) => {
        const list = painted.get(this) ?? [];
        list.push(img);
        painted.set(this, list);
      },
    } as unknown as CanvasRenderingContext2D;
  });
  return {
    lastPainted(canvas: HTMLCanvasElement): ImageData | undefined {
      const list = painted.get(canvas);
      return list?.[list.length - 1];
    },
  };
}

async function openPixelStep() {
  render(<App />);
  await screen.findByTestId('page-sprites');
  await userEvent.click(within(screen.getByTestId('wizard-step-pixel')).getByRole('button'));
  await screen.findByTestId('step-pixel');
}

async function waitPixelReady(timeoutMs = 60_000) {
  await waitFor(() => expect(pixel().output).not.toBeNull(), { timeout: timeoutMs });
}

async function setManualGrid(value: string) {
  await userEvent.selectOptions(screen.getByTestId('pixel-grid-manual'), value);
}

beforeEach(() => {
  resetStudio();
  registerShellAutomation();
  window.location.hash = '#/sprites';
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('Pixel pass step', () => {
  it('appears in the wizard as an available step and shows an empty gate with sample and upload paths', async () => {
    stubFetch();
    installCanvasRecorder();
    render(<App />);
    await screen.findByTestId('page-sprites');

    expect(screen.getByTestId('wizard-step-pixel')).toHaveAttribute('data-state', 'available');
    await userEvent.click(within(screen.getByTestId('wizard-step-pixel')).getByRole('button'));
    expect(screen.getByTestId('wizard-step-pixel')).toHaveAttribute('data-state', 'current');

    expect(screen.getByTestId('step-pixel')).toHaveAttribute('data-state', 'empty');
    expect(screen.getByTestId('pixel-empty')).toBeInTheDocument();
    expect(screen.getByTestId('pixel-load-sample')).toBeEnabled();
    expect(screen.getByTestId('pixel-upload')).toBeInTheDocument();
    expect(screen.getByTestId('pixel-go-to-slice')).toBeInTheDocument();
    expect(pixel()).toMatchObject({ status: 'idle', source: null, output: null });
    expect(pixel().grid).toMatchObject({ manual: null, detection: null, source: 'none' });
  });

  it('uploads the noise fixture, flags the low-confidence grid, and a manual 4 grid rebuilds the preview at 64×64 (VAL-PIXEL-002)', async () => {
    stubFetch();
    const recorder = installCanvasRecorder();
    await openPixelStep();

    await userEvent.upload(screen.getByTestId('pixel-upload'), noiseFile());
    await waitPixelReady(120_000);

    // Low-confidence indication is visible before the override.
    expect(screen.getByTestId('pixel-grid-detection')).toHaveAttribute('data-reliable', 'false');
    expect(screen.getByTestId('pixel-grid-detection').textContent).toMatch(/no reliable grid/i);
    expect(pixel().grid.lowConfidence).toBe(true);
    expect(pixel().grid.detection!.reliable).toBe(false);
    const canvas = screen.getByTestId('pixel-preview-canvas') as HTMLCanvasElement;
    expect(recorder.lastPainted(canvas)!.width).toBe(256);

    await setManualGrid('4');
    await waitFor(() => expect(pixel().output!.width).toBe(64), { timeout: 60_000 });

    // The preview rebuilt at native 64×64 and the manual value plus the confidence status stay visible.
    expect(recorder.lastPainted(canvas)!.width).toBe(64);
    expect(recorder.lastPainted(canvas)!.height).toBe(64);
    expect(canvas).toHaveAttribute('data-native-width', '64');
    expect((screen.getByTestId('pixel-grid-manual') as HTMLSelectElement).value).toBe('4');
    expect(screen.getByTestId('pixel-grid-detection')).toHaveAttribute('data-reliable', 'false');
    expect(screen.getByTestId('pixel-grid-source').textContent).toMatch(/manual/i);
    expect(pixel()).toMatchObject({
      status: 'ready',
      source: { kind: 'upload', fileName: 'noise-256.png', width: 256, height: 256 },
      grid: { manual: 4, source: 'manual', x: 4, y: 4, lowConfidence: true },
      output: { width: 64, height: 64, frameCount: 1 },
    });
  }, 240_000);

  it('applies a manual 4 grid, 8-colour palette and ordered dithering to the bundled sample and exports a native sheet (VAL-PIXEL-006)', async () => {
    stubFetch();
    installCanvasRecorder();
    const captured: CapturedDownload[] = installDownloadCapture();
    await openPixelStep();

    await userEvent.click(screen.getByTestId('pixel-load-sample'));
    await waitFor(() => expect(pixel().source?.frameCount).toBe(9), { timeout: 120_000 });
    await waitPixelReady(120_000);

    const firstFrame = useSprite.getState().clips.flatMap((clip) => clip.frames)[0]!;
    const cellW = firstFrame.width;
    const cellH = firstFrame.height;
    expect(cellW % 4).toBe(0);
    expect(cellH % 4).toBe(0);

    await setManualGrid('4');
    await waitFor(() => expect(pixel().output!.width).toBe(cellW / 4), { timeout: 120_000 });
    await userEvent.click(screen.getByTestId('pixel-dither-bayer2'));
    await waitFor(() => expect(pixel().dither.mode).toBe('bayer2'), { timeout: 120_000 });
    // Wait for the dithered rebuild to land before exporting, so the sheet matches the shown settings.
    await waitFor(() => expect(pixel().busy).toBeNull(), { timeout: 120_000 });

    expect(pixel()).toMatchObject({
      status: 'ready',
      grid: { manual: 4, source: 'manual' },
      palette: { mode: 'auto', size: 8 },
      dither: { mode: 'bayer2' },
      output: { frameCount: 9, width: cellW / 4, height: cellH / 4 },
    });
    expect(pixel().palette.colors!.length).toBeLessThanOrEqual(8);

    await userEvent.click(screen.getByTestId('pixel-export-sheet'));
    await waitFor(() => expect(captured.length).toBe(1), { timeout: 120_000 });

    const download = captured[0]!;
    expect(download.name).toBe('Fox Mechanic sample-pixel.png');
    const png = PngJs.sync.read(Buffer.from(await download.blob.arrayBuffer()));
    const nativeW = cellW / 4;
    const nativeH = cellH / 4;
    expect(png.width).toBe(4 * nativeW);
    expect(png.height).toBe(3 * nativeH);
    const alphas = new Set<number>();
    const colours = new Set<string>();
    for (let i = 3; i < png.data.length; i += 4) {
      alphas.add(png.data[i]!);
      if (png.data[i]! === 255) colours.add(`${png.data[i - 3]},${png.data[i - 2]},${png.data[i - 1]}`);
    }
    expect([...alphas].sort()).toEqual([0, 255]);
    expect(colours.size).toBeLessThanOrEqual(8);

    expect(await screen.findByTestId('pixel-export-done')).toBeInTheDocument();
    expect(pixel().export.lastExport).toMatchObject({
      name: 'Fox Mechanic sample-pixel.png',
      width: 4 * nativeW,
      height: 3 * nativeH,
      columns: 4,
      rows: 3,
      frameCount: 9,
    });
  }, 300_000);

  it('switches to the fixed PICO-8 palette with 16 visible swatches', async () => {
    stubFetch();
    installCanvasRecorder();
    await openPixelStep();

    await userEvent.upload(screen.getByTestId('pixel-upload'), noiseFile());
    await waitPixelReady(120_000);
    await setManualGrid('4');
    await waitFor(() => expect(pixel().output!.width).toBe(64), { timeout: 60_000 });

    await userEvent.click(screen.getByTestId('pixel-palette-pico8'));
    await waitFor(() => expect(pixel().palette.source).toBe('fixed'), { timeout: 60_000 });

    const swatches = screen.getAllByTestId(/^pixel-palette-swatch-/);
    expect(swatches).toHaveLength(16);
    expect(pixel().palette).toMatchObject({ mode: 'pico-8', size: 16, name: 'PICO-8' });
  }, 240_000);

  it('reports an undecodable upload honestly and recovers through the sample', async () => {
    stubFetch();
    installCanvasRecorder();
    await openPixelStep();

    await userEvent.upload(screen.getByTestId('pixel-upload'), brokenFile());
    await waitFor(() => expect(screen.getByTestId('pixel-error')).toBeInTheDocument(), { timeout: 60_000 });
    expect(screen.getByTestId('pixel-error').textContent).toMatch(/broken\.png/i);
    expect(pixel().status).toBe('error');

    await userEvent.click(screen.getByTestId('pixel-load-sample'));
    await waitFor(() => expect(pixel().source?.frameCount).toBe(9), { timeout: 120_000 });
    await waitPixelReady(120_000);
    expect(screen.queryByTestId('pixel-error')).not.toBeInTheDocument();
    expect(pixel().status).toBe('ready');
  }, 300_000);
});
