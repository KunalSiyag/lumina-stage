import fs from 'node:fs';
import path from 'node:path';
import { PNG as PngJs } from 'pngjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const pipelineHarness = vi.hoisted(() => ({ calls: [] as string[] }));

vi.mock('../../../../src/shared/pipeline/workers', async () => {
  const { inProcessPipelineClient } = await import('../../../fixtures/pipeline-worker');
  const base = inProcessPipelineClient();
  const callLoose = base.call as unknown as (op: string, payload: unknown, transfer?: Transferable[]) => Promise<unknown>;
  return {
    createPipelineClient: () => ({
      call(op: string, payload: unknown, transfer?: Transferable[]) {
        pipelineHarness.calls.push(op);
        return callLoose(op, payload, transfer);
      },
      terminate: () => base.terminate(),
    }),
  };
});

vi.mock('../../../../src/shared/export/workers', async () => {
  const { inProcessExportClient } = await import('../../../fixtures/export-worker');
  return { createExportClient: () => inProcessExportClient() };
});

import type { RgbaImage } from '../../../../src/shared/image/rgba';
import { PICO_8 } from '../../../../src/shared/pipeline/pixelize';
import { installDownloadCapture, type CapturedDownload } from '../photo/helpers';
import { pixelSnapshot } from '../../../../src/studio/sprite/pixelSnapshot';
import { resetPixelFlow, usePixelFlow } from '../../../../src/studio/sprite/pixelFlow';
import { resetExportClient } from '../../../../src/studio/sprite/exportClient';
import { useSprite } from '../../../../src/studio/sprite/spriteStore';
import type { EditorClip } from '../../../../src/studio/sprite/types';
import { blank, fillRect, pngBytes } from '../../../fixtures/synthetic';

const UPLOADS = path.resolve(__dirname, '../../../fixtures/upload');

function noiseFile(name = 'noise-256.png'): File {
  return new File([new Uint8Array(fs.readFileSync(path.join(UPLOADS, name)))], name, { type: 'image/png' });
}

function imageFile(image: RgbaImage, name: string): File {
  return new File([new Uint8Array(pngBytes(image))], name, { type: 'image/png' });
}

/** Four flat blocks per frame so every frame shares one palette. */
function flatFrame(width: number, height: number, colours: readonly (readonly [number, number, number])[]): RgbaImage {
  const image = blank(width, height);
  const rows = colours.length;
  colours.forEach((colour, index) => {
    const y0 = Math.floor((height * index) / rows);
    const y1 = Math.floor((height * (index + 1)) / rows);
    fillRect(image, 0, y0, width, y1 - y0, [colour[0], colour[1], colour[2], 255]);
  });
  return image;
}

function editorClip(name: string, frames: RgbaImage[], fps = 12): EditorClip {
  return {
    id: `clip-${name}`,
    name,
    stripAssetId: null,
    requestedCount: frames.length,
    boxes: [],
    manualBoxes: null,
    frameAssetIds: frames.map((_, index) => `${name}-frame-${index}`),
    fps,
    loop: true,
    frames,
    frameHashes: frames.map(() => 'hash'),
  };
}

function injectProject(name: string, clips: EditorClip[]): void {
  useSprite.setState({ projectId: `proj-${name}`, name, clips });
}

async function until(condition: () => boolean, timeoutMs = 60_000): Promise<void> {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeoutMs) throw new Error('Timed out waiting for the pixel flow.');
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
}

async function decoded(captured: CapturedDownload): Promise<{ width: number; height: number; data: Buffer }> {
  const png = PngJs.sync.read(Buffer.from(await captured.blob.arrayBuffer()));
  return { width: png.width, height: png.height, data: Buffer.from(png.data) };
}

function opaqueColoursOf(width: number, height: number, data: Buffer): Set<string> {
  const seen = new Set<string>();
  for (let i = 0; i < width * height; i += 1) {
    if (data[i * 4 + 3]! === 255) seen.add(`${data[i * 4]},${data[i * 4 + 1]},${data[i * 4 + 2]}`);
  }
  return seen;
}

const PICO_KEYS = new Set(PICO_8.colors.map((colour) => `${colour[0]},${colour[1]},${colour[2]}`));

beforeEach(() => {
  resetPixelFlow();
  resetExportClient();
  pipelineHarness.calls = [];
  useSprite.getState().reset();
  vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('The pixel pass never fetches.'))));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  resetPixelFlow();
  resetExportClient();
});

describe('pixel flow source loading', () => {
  it('refuses an empty project honestly and stays idle', async () => {
    useSprite.getState().reset();
    await usePixelFlow.getState().loadProjectFrames();

    const state = usePixelFlow.getState();
    expect(state.source).toBeNull();
    expect(state.error).toMatch(/no aligned clips/i);
    expect(pixelSnapshot()).toMatchObject({ status: 'error', source: null, output: null });
  });

  it('adopts the project clips: one detection pass for every frame, then a build', async () => {
    injectProject('Hero', [
      editorClip('idle', [flatFrame(48, 64, [[200, 40, 40], [30, 40, 200]]), flatFrame(48, 64, [[200, 40, 40], [20, 200, 90]])]),
      editorClip('walk', [flatFrame(48, 64, [[200, 40, 40], [30, 40, 200]])]),
    ]);
    await usePixelFlow.getState().loadProjectFrames();
    await until(() => usePixelFlow.getState().result !== null);

    const state = usePixelFlow.getState();
    expect(state.error).toBeNull();
    expect(state.source).toMatchObject({ kind: 'project', label: 'Hero', frameCount: 3, width: 48, height: 64 });
    expect(state.detection).not.toBeNull();
    expect(state.detection!.frameCount).toBe(3);
    // One detection pass for the whole character (three frames in one call), then one build.
    expect(pipelineHarness.calls.filter((op) => op === 'detectGrid')).toHaveLength(1);
    expect(pipelineHarness.calls.filter((op) => op === 'pixelize')).toHaveLength(1);
  });

  it('keeps the one detection while options change; the manual grid override wins (VAL-PIXEL-002 logic)', async () => {
    injectProject('Fox Mechanic sample', [editorClip('idle', [flatFrame(64, 64, [[10, 20, 30], [200, 40, 40]])])]);
    await usePixelFlow.getState().loadProjectFrames();
    await until(() => usePixelFlow.getState().result !== null);
    const detectionBefore = usePixelFlow.getState().detection;

    await usePixelFlow.getState().setManualGrid(4);
    await until(() => usePixelFlow.getState().result?.grid.x === 4);

    const state = usePixelFlow.getState();
    expect(state.result!.grid).toEqual({ x: 4, y: 4 });
    expect(state.result!.gridSource).toBe('manual');
    // Detection is NOT recomputed per option change, and it stays visible for the confidence status.
    expect(state.detection).toBe(detectionBefore);
    expect(pipelineHarness.calls.filter((op) => op === 'detectGrid')).toHaveLength(1);
    expect(pixelSnapshot().grid).toMatchObject({ manual: 4, source: 'manual', x: 4, y: 4 });
  });

  it('clears the manual override back to the detected grid', async () => {
    injectProject('Hero', [editorClip('idle', [flatFrame(64, 64, [[10, 20, 30], [200, 40, 40]])])]);
    await usePixelFlow.getState().loadProjectFrames();
    await until(() => usePixelFlow.getState().result !== null);
    await usePixelFlow.getState().setManualGrid(4);
    await until(() => usePixelFlow.getState().result?.grid.x === 4);

    await usePixelFlow.getState().setManualGrid(null);
    await until(() => usePixelFlow.getState().result?.gridSource === 'detected');

    expect(pixelSnapshot().grid).toMatchObject({ manual: null, source: 'detected' });
  });

  it('rejects mixed frame sizes honestly instead of building a broken sheet', async () => {
    injectProject('Mixed', [
      editorClip('idle', [flatFrame(48, 64, [[10, 20, 30]])]),
      editorClip('walk', [flatFrame(32, 32, [[200, 40, 40]])]),
    ]);
    await usePixelFlow.getState().loadProjectFrames();
    await until(() => usePixelFlow.getState().error !== null || usePixelFlow.getState().source !== null, 5000);

    const state = usePixelFlow.getState();
    expect(state.source).toBeNull();
    expect(state.error).toMatch(/one shared frame size/i);
  });
});

describe('pixel flow upload path', () => {
  it('reports the noise fixture as a low-confidence grid and a manual 4 override yields 64×64 native (VAL-PIXEL-002)', async () => {
    await usePixelFlow.getState().uploadFile(noiseFile('noise-256.png'));
    await until(() => usePixelFlow.getState().result !== null);

    const state = usePixelFlow.getState();
    expect(state.source).toMatchObject({ kind: 'upload', fileName: 'noise-256.png', frameCount: 1, width: 256, height: 256 });
    expect(state.detection!.reliable).toBe(false);
    expect(state.detection!.confidence).toBeLessThanOrEqual(0.3);
    expect(state.result!.frames[0]!.width).toBe(256);

    await usePixelFlow.getState().setManualGrid(4);
    await until(() => usePixelFlow.getState().result?.frames[0]!.width === 64);

    const built = usePixelFlow.getState().result!;
    expect(built.frames[0]!.width).toBe(64);
    expect(built.frames[0]!.height).toBe(64);
    expect(built.grid).toEqual({ x: 4, y: 4 });
    expect(pixelSnapshot()).toMatchObject({
      status: 'ready',
      source: { width: 256, height: 256 },
      grid: { manual: 4, lowConfidence: true },
      output: { width: 64, height: 64, frameCount: 1 },
    });
  }, 90_000);

  it('rejects an undecodable upload without touching the current source', async () => {
    injectProject('Hero', [editorClip('idle', [flatFrame(48, 64, [[10, 20, 30]])])]);
    await usePixelFlow.getState().loadProjectFrames();
    await until(() => usePixelFlow.getState().result !== null);
    const before = usePixelFlow.getState().source;

    await usePixelFlow.getState().uploadFile(new File([new Uint8Array([1, 2, 3, 4])], 'broken.png', { type: 'image/png' }));

    const state = usePixelFlow.getState();
    expect(state.source).toBe(before);
    expect(state.error).toMatch(/broken\.png/i);
  });
});

describe('pixel flow options', () => {
  it('defaults to automatic eight-colour palettes and dithering off', async () => {
    await usePixelFlow.getState().uploadFile(noiseFile('noise-256.png'));
    await until(() => usePixelFlow.getState().result !== null);

    expect(usePixelFlow.getState().dither).toBe('off');
    expect(usePixelFlow.getState().paletteMode).toBe('auto');
    expect(usePixelFlow.getState().paletteSize).toBe(8);
    const result = usePixelFlow.getState().result!;
    expect(result.palette.length).toBeLessThanOrEqual(8);
    expect(result.dither).toBe('off');
  }, 90_000);

  it('shares one automatic palette across every frame of the character', async () => {
    injectProject('Hero', [
      editorClip('idle', [
        flatFrame(48, 64, [[200, 40, 40], [30, 40, 200]]),
        flatFrame(48, 64, [[20, 200, 90], [255, 230, 40]]),
      ]),
    ]);
    await usePixelFlow.getState().loadProjectFrames();
    await until(() => usePixelFlow.getState().result !== null);
    await usePixelFlow.getState().setManualGrid(4);
    await until(() => usePixelFlow.getState().result?.grid.x === 4);

    const result = usePixelFlow.getState().result!;
    const paletteKeys = new Set(result.palette.map((colour) => `${colour[0]},${colour[1]},${colour[2]}`));
    expect(paletteKeys.size).toBeLessThanOrEqual(8);
    for (const frame of result.frames) {
      for (let i = 0; i < frame.data.length; i += 4) {
        if (frame.data[i + 3]! === 255) {
          expect(paletteKeys.has(`${frame.data[i]},${frame.data[i + 1]},${frame.data[i + 2]}`)).toBe(true);
        } else {
          expect(frame.data[i + 3]!).toBe(0);
        }
      }
    }
  });

  it('applies the fixed PICO-8 palette exactly', async () => {
    injectProject('Hero', [editorClip('idle', [flatFrame(48, 64, [[200, 40, 40], [30, 40, 200]])])]);
    await usePixelFlow.getState().loadProjectFrames();
    await until(() => usePixelFlow.getState().result !== null);
    await usePixelFlow.getState().setPaletteMode('pico-8');
    await until(() => usePixelFlow.getState().result?.paletteSource === 'fixed');

    const result = usePixelFlow.getState().result!;
    expect(result.paletteName).toBe('PICO-8');
    expect(result.palette).toHaveLength(16);
    for (const frame of result.frames) {
      for (let i = 0; i < frame.data.length; i += 4) {
        if (frame.data[i + 3]! === 255) {
          expect(PICO_KEYS.has(`${frame.data[i]},${frame.data[i + 1]},${frame.data[i + 2]}`)).toBe(true);
        }
      }
    }
    expect(pixelSnapshot().palette).toMatchObject({ mode: 'pico-8', source: 'fixed', name: 'PICO-8' });
  });

  it('rebuilds byte-identically for identical options and changes pixels when dithering turns on', async () => {
    // Fake pixel art: 16 four-px blocks of a fine grey ramp, more distinct block colours than
    // the eight palette entries, so the ordered dither can flip quantization decisions.
    const latticeRamp = blank(64, 8);
    for (let block = 0; block < 16; block += 1) {
      fillRect(latticeRamp, block * 4, 0, 4, 8, [block * 17, 128, 128, 255]);
    }
    await usePixelFlow.getState().uploadFile(imageFile(latticeRamp, 'ramp.png'));
    await until(() => usePixelFlow.getState().result !== null);
    await usePixelFlow.getState().setManualGrid(4);
    await until(() => usePixelFlow.getState().result?.grid.x === 4);

    const first = usePixelFlow.getState().result!.frames.map((frame) => Buffer.from(frame.data).toString('hex'));
    await usePixelFlow.getState().rebuild();
    await until(() => usePixelFlow.getState().result !== null);
    const second = usePixelFlow.getState().result!.frames.map((frame) => Buffer.from(frame.data).toString('hex'));
    expect(second).toEqual(first);

    await usePixelFlow.getState().setDither('bayer4');
    await until(() => usePixelFlow.getState().result?.dither === 'bayer4');
    const dithered = usePixelFlow.getState().result!.frames.map((frame) => Buffer.from(frame.data).toString('hex'));
    expect(dithered).not.toEqual(first);
    expect(pixelSnapshot().dither).toMatchObject({ mode: 'bayer4' });
  });
});

describe('pixel flow native export (VAL-PIXEL-006)', () => {
  it('exports the pixelized frames as a native PNG sheet and records the honest layout', async () => {
    const captured = installDownloadCapture();
    injectProject('Fox Mechanic sample', [
      editorClip('idle', [
        flatFrame(64, 64, [[200, 40, 40], [30, 40, 200]]),
        flatFrame(64, 64, [[20, 200, 90], [255, 230, 40]]),
        flatFrame(64, 64, [[10, 20, 30], [200, 40, 40]]),
        flatFrame(64, 64, [[30, 40, 200], [20, 200, 90]]),
      ]),
      editorClip('walk', [flatFrame(64, 64, [[200, 40, 40], [30, 40, 200]])]),
    ]);
    await usePixelFlow.getState().loadProjectFrames();
    await until(() => usePixelFlow.getState().result !== null);
    await usePixelFlow.getState().setManualGrid(4);
    await until(() => usePixelFlow.getState().result?.grid.x === 4);
    await usePixelFlow.getState().setDither('bayer2');
    await until(() => usePixelFlow.getState().result?.dither === 'bayer2');

    const file = await usePixelFlow.getState().exportSheet();
    expect(file).not.toBeNull();
    await until(() => captured.length > 0);
    expect(captured).toHaveLength(1);

    const download = captured[0]!;
    expect(download.name).toBe('Fox Mechanic sample-pixel.png');
    const png = await decoded(download);
    // 5 frames of 16×16 native cells, 4 columns, so 2 rows: 64 × 32 sheet.
    expect(png.width).toBe(64);
    expect(png.height).toBe(32);
    const colours = opaqueColoursOf(png.width, png.height, png.data);
    expect(colours.size).toBeLessThanOrEqual(8);
    const alphas = new Set<number>();
    for (let i = 3; i < png.data.length; i += 4) alphas.add(png.data[i]!);
    expect([...alphas].every((alpha) => alpha === 0 || alpha === 255)).toBe(true);

    const state = usePixelFlow.getState();
    expect(state.exportError).toBeNull();
    expect(state.downloadCount).toBe(1);
    expect(state.exportRecord).toMatchObject({
      name: 'Fox Mechanic sample-pixel.png',
      width: 64,
      height: 32,
      columns: 4,
      rows: 2,
      cellW: 16,
      cellH: 16,
      frameCount: 5,
    });
    expect(pixelSnapshot().export.lastExport).toMatchObject({ width: 64, height: 32, frameCount: 5 });
  });

  it('refuses the export before a build and reports it honestly', async () => {
    const captured = installDownloadCapture();
    const file = await usePixelFlow.getState().exportSheet();
    expect(file).toBeNull();
    expect(captured).toHaveLength(0);
    expect(usePixelFlow.getState().exportError).toMatch(/nothing to export/i);
  });
});

describe('pixel flow lifecycle', () => {
  it('reset() clears the whole pass', async () => {
    await usePixelFlow.getState().uploadFile(noiseFile('noise-256.png'));
    await until(() => usePixelFlow.getState().result !== null);
    expect(usePixelFlow.getState().source).not.toBeNull();

    usePixelFlow.getState().reset();

    const state = usePixelFlow.getState();
    expect(state.source).toBeNull();
    expect(state.frames).toBeNull();
    expect(state.result).toBeNull();
    expect(state.detection).toBeNull();
    expect(state.manualGrid).toBeNull();
    expect(state.exportRecord).toBeNull();
    expect(pixelSnapshot()).toMatchObject({ status: 'idle', grid: { manual: null, detection: null }, output: null });
  }, 90_000);
});
