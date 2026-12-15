import 'fake-indexeddb/auto';
import { Blob as NodeBlob } from 'node:buffer';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { unzipSync } from 'fflate';
import { PNG } from 'pngjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deleteStudioDatabase } from '../../../../src/shared/store';
import { parseApng } from '../../../fixtures/apng-decode';
import { createControlledExportClient } from '../../../fixtures/export-worker';
import { parseGif } from '../../../fixtures/gif-decode';
import { inProcessPipelineClient } from '../../../fixtures/pipeline-worker';
import { noiseFrame } from '../../../fixtures/sprite-fixture';

const workerHarness = { current: createControlledExportClient() };

vi.mock('../../../../src/shared/pipeline/workers', () => ({
  createPipelineClient: () => inProcessPipelineClient(),
}));

vi.mock('../../../../src/shared/export/workers', () => ({
  createExportClient: () => workerHarness.current.client,
}));

import { App } from '../../../../src/studio/App';
import { openSavedProject, saveCurrentProject } from '../../../../src/studio/library/projectActions';
import { registerShellAutomation } from '../../../../src/studio/shell';
import { useSprite } from '../../../../src/studio/sprite/spriteStore';
import { resetStudio } from '../helpers';
import { stubCanvas, stubFetch } from './wizardHelpers';

interface CapturedDownload {
  filename: string;
  mime: string;
  bytes: Uint8Array;
}

interface ExportAutomation {
  ready: boolean;
  issue: string | null;
  baseName: string;
  columns: number;
  layout: { cols: number; rows: number; w: number; h: number } | null;
  totalFrames: number;
  metaImage: string;
  clipOrder: string[];
  selectedClipId: string | null;
  selectedClipName: string | null;
  filenames: Record<'sheet' | 'texturepacker' | 'aseprite' | 'zip' | 'gif' | 'apng', string | null>;
  busy: boolean;
  busyKind: string | null;
  consistentSheetAndJson: boolean;
  staleSheetKinds: string[];
  error: { kind: string; name: string; message: string } | null;
  lastExport: { kind: string; name: string; byteLength: number; baseName: string; columns: number | null } | null;
  completed: Record<string, { kind: string; name: string; byteLength: number; baseName: string; columns: number | null }>;
  downloadCount: number;
}

const studio = () =>
  (
    window as unknown as {
      __studio: {
        project: { saved: boolean };
        sprite: {
          step: string;
          clips: Array<{ id: string; name: string; frameCount: number }>;
          export: ExportAutomation;
        };
      };
    }
  ).__studio;
const exportState = () => studio().sprite.export;

/** Intercepts Blob URL creation and hidden anchor clicks so tests receive the exact downloaded bytes and filenames. */
function installDownloadCapture() {
  const blobByUrl = new Map<string, Blob>();
  const captured: CapturedDownload[] = [];
  let seq = 0;

  const createSpy = vi.spyOn(URL, 'createObjectURL').mockImplementation((obj: Blob | MediaSource) => {
    const url = `blob:test-export-${++seq}`;
    if (obj instanceof Blob) blobByUrl.set(url, obj);
    return url;
  });
  const revokeSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);

  const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    const blob = blobByUrl.get(this.href);
    if (!blob) return;
    const filename = this.download;
    const mime = blob.type;
    // FileReader/arrayBuffer works asynchronously in jsdom, so also read synchronously if available via pending promise.
    pendingReads.push(
      blob.arrayBuffer().then((buf) => {
        captured.push({ filename, mime, bytes: new Uint8Array(buf) });
      }),
    );
  });

  const pendingReads: Promise<void>[] = [];

  return {
    captured,
    createSpy,
    revokeSpy,
    clickSpy,
    async flush(): Promise<CapturedDownload[]> {
      await Promise.all(pendingReads.splice(0));
      return captured;
    },
  };
}

beforeEach(async () => {
  vi.stubGlobal('Blob', NodeBlob);
  await deleteStudioDatabase();
  workerHarness.current = createControlledExportClient();
  resetStudio();
  registerShellAutomation();
  stubCanvas();
  window.location.hash = '#/sprites';
});

afterEach(async () => {
  workerHarness.current.releaseAll();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await deleteStudioDatabase();
});

describe('Export step (VAL-EXPORT-007 & m2-downloads)', () => {
  it('starts empty when there are no clips and loads the sample sprite project keyless', async () => {
    stubFetch();
    const user = userEvent.setup();
    render(<App />);

    await user.click(within(await screen.findByTestId('wizard-step-export')).getByRole('button'));
    expect(await screen.findByTestId('step-export')).toHaveAttribute('data-state', 'empty');
    expect(exportState().ready).toBe(false);

    await user.click(screen.getByTestId('export-load-sample'));
    await waitFor(() => expect(screen.getByTestId('step-export')).toHaveAttribute('data-state', 'ready'));

    expect(exportState().ready).toBe(true);
    expect(exportState().clipOrder).toEqual(['idle', 'walk', 'jump']);
    expect(exportState().totalFrames).toBe(9);
    expect(studio().sprite.clips.find((c) => c.id === exportState().selectedClipId)?.frameCount).toBeGreaterThan(1);
    expect(exportState().metaImage).toBe(exportState().filenames.sheet);
  });

  it('downloads and independently decodes all six universal export artifacts with consistent baseName and columns', async () => {
    stubFetch();
    const downloads = installDownloadCapture();
    const user = userEvent.setup();
    render(<App />);

    await user.click(within(await screen.findByTestId('wizard-step-export')).getByRole('button'));
    await user.click(screen.getByTestId('export-load-sample'));
    await waitFor(() => expect(screen.getByTestId('step-export')).toHaveAttribute('data-state', 'ready'));

    // Set explicit baseName and columns to verify consistency across sheet + both JSON formats.
    const baseInput = screen.getByTestId('export-basename');
    await user.clear(baseInput);
    await user.type(baseInput, 'fox-hero');
    await user.click(screen.getByTestId('export-columns-preset-3'));

    // Select the multi-frame `walk` clip (4 frames @ 12 fps) for GIF & APNG.
    const walkClip = useSprite.getState().clips.find((c) => c.name === 'walk')!;
    await user.click(screen.getByTestId(`export-clip-${walkClip.id}`));
    expect(exportState().selectedClipName).toBe('walk');
    expect(exportState().baseName).toBe('fox-hero');
    expect(exportState().columns).toBe(3);

    const kinds = ['sheet', 'texturepacker', 'aseprite', 'zip', 'gif', 'apng'] as const;
    for (const kind of kinds) {
      await user.click(screen.getByTestId(`export-download-${kind}`));
      await waitFor(() => expect(exportState().completed[kind]).toBeTruthy());
    }

    const files = await downloads.flush();
    expect(files).toHaveLength(6);
    expect(workerHarness.current.calls).toHaveLength(6);
    expect(exportState().consistentSheetAndJson).toBe(true);

    const byName = new Map(files.map((f) => [f.filename, f]));
    const sheetFile = byName.get('fox-hero.png')!;
    const tpFile = byName.get('fox-hero.json')!;
    const aseFile = byName.get('fox-hero-aseprite.json')!;
    const zipFile = byName.get('fox-hero-frames.zip')!;
    const gifFile = byName.get('fox-hero-walk.gif')!;
    const apngFile = byName.get('fox-hero-walk.png')!;
    expect(sheetFile && tpFile && aseFile && zipFile && gifFile && apngFile).toBeTruthy();

    // 1. Uniform-grid PNG sheet decoded independently with pngjs.
    const decodedSheet = PNG.sync.read(Buffer.from(sheetFile.bytes));
    const cell = useSprite.getState().alignment.cell!;
    expect(decodedSheet.width).toBe(3 * cell.w);
    expect(decodedSheet.height).toBe(3 * cell.h);

    // 2. TexturePacker JSON matches sheet filename, dimensions, clip order, and bottom-centre pivot.
    const tp = JSON.parse(new TextDecoder().decode(tpFile.bytes));
    expect(tp.meta.image).toBe('fox-hero.png');
    expect(tp.meta.size).toEqual({ w: decodedSheet.width, h: decodedSheet.height });
    expect(Object.keys(tp.frames)).toEqual([
      'idle_0', 'idle_1', 'idle_2', 'idle_3',
      'walk_0', 'walk_1', 'walk_2', 'walk_3',
      'jump_0',
    ]);
    expect(tp.animations.walk).toEqual(['walk_0', 'walk_1', 'walk_2', 'walk_3']);
    expect(tp.frames.idle_0.pivot).toEqual({ x: 0.5, y: 1 });
    expect(tp.frames.idle_0.anchor).toEqual({ x: 0.5, y: 1 });

    // 3. Aseprite JSON matches sheet filename, numeric keys, tags, and ms durations.
    const ase = JSON.parse(new TextDecoder().decode(aseFile.bytes));
    expect(ase.meta.image).toBe('fox-hero.png');
    expect(ase.meta.size).toEqual({ w: decodedSheet.width, h: decodedSheet.height });
    expect(Object.keys(ase.frames)).toEqual(['0', '1', '2', '3', '4', '5', '6', '7', '8']);
    expect(ase.meta.frameTags.map((t: { name: string; from: number; to: number }) => [t.name, t.from, t.to])).toEqual([
      ['idle', 0, 3],
      ['walk', 4, 7],
      ['jump', 8, 8],
    ]);
    expect(ase.frames['0'].duration).toBe(125);
    expect(ase.frames['4'].duration).toBe(83);

    // 4. ZIP unzips with fflate to the 9 ordered PNG frames and decodes cleanly.
    expect(zipFile.bytes[0]).toBe(0x50);
    expect(zipFile.bytes[1]).toBe(0x4b);
    const unzipped = unzipSync(zipFile.bytes);
    expect(Object.keys(unzipped)).toEqual([
      'idle_0.png', 'idle_1.png', 'idle_2.png', 'idle_3.png',
      'walk_0.png', 'walk_1.png', 'walk_2.png', 'walk_3.png',
      'jump_0.png',
    ]);
    const walk0Png = PNG.sync.read(Buffer.from(unzipped['walk_0.png']!));
    expect(walk0Png.width).toBe(cell.w);
    expect(walk0Png.height).toBe(cell.h);
    expect(Buffer.from(walk0Png.data).equals(Buffer.from(walkClip.frames[0]!.data))).toBe(true);

    // 5. GIF decodes with independent block parser: GIF89a, 4 frames, 8 cs delays, binary alpha, infinite loop.
    expect(String.fromCharCode(...gifFile.bytes.subarray(0, 6))).toBe('GIF89a');
    const decodedGif = parseGif(gifFile.bytes);
    expect(decodedGif.frames).toHaveLength(4);
    expect(decodedGif.frames.map((f) => f.delayCs)).toEqual([8, 8, 8, 8]);
    expect(decodedGif.loopCount).toBe(0);
    for (const frame of decodedGif.frames) {
      for (let i = 3; i < frame.rgba.length; i += 4) {
        expect(frame.rgba[i] === 0 || frame.rgba[i] === 255).toBe(true);
      }
    }

    // 6. APNG decodes losslessly with exact 1/12 s rational delays and matching RGBA pixels.
    const decodedApng = parseApng(apngFile.bytes);
    expect(decodedApng.frames).toHaveLength(4);
    expect(decodedApng.numPlays).toBe(0);
    decodedApng.frames.forEach((frame, i) => {
      expect(frame.delayNum / frame.delayDen).toBeCloseTo(1 / 12, 6);
      expect(Buffer.from(frame.canvas).equals(Buffer.from(walkClip.frames[i]!.data))).toBe(true);
    });
  }, 30_000);

  it('downloads the complete six-file Godot package from the keyless sample', async () => {
    stubFetch();
    const downloads = installDownloadCapture();
    const user = userEvent.setup();
    render(<App />);

    await user.click(within(await screen.findByTestId('wizard-step-export')).getByRole('button'));
    await user.click(screen.getByTestId('export-load-sample'));
    await waitFor(() => expect(screen.getByTestId('step-export')).toHaveAttribute('data-state', 'ready'));

    await user.click(screen.getByTestId('export-download-godot'));
    await waitFor(() => expect(exportState().completed.godot).toBeTruthy(), { timeout: 20_000 });
    expect(exportState().lastExport).toMatchObject({ kind: 'godot', name: 'fox-mechanic-sample-godot.zip' });

    const files = await downloads.flush();
    expect(files).toHaveLength(1);
    const entries = unzipSync(files[0]!.bytes);
    const stem = 'fox-mechanic-sample';
    expect(Object.keys(entries)).toEqual([
      `${stem}.png`,
      `${stem}_n.png`,
      `${stem}.tres`,
      `${stem}_canvas.tres`,
      `${stem}_lit.tres`,
      'README.txt',
    ]);
    const color = PNG.sync.read(Buffer.from(entries[`${stem}.png`]!));
    const normal = PNG.sync.read(Buffer.from(entries[`${stem}_n.png`]!));
    expect([normal.width, normal.height]).toEqual([color.width, color.height]);
    expect(new TextDecoder().decode(entries['README.txt'])).toMatch(/copy all six files/i);
    for (const name of [`${stem}.tres`, `${stem}_canvas.tres`, `${stem}_lit.tres`]) {
      const resource = new TextDecoder().decode(entries[name]);
      for (const match of resource.matchAll(/path="([^"]+)"/g)) {
        expect(Object.hasOwn(entries, match[1]!)).toBe(true);
      }
    }
  }, 30_000);

  it('shows a visible busy state while high-entropy GIF quantization runs off the UI thread', async () => {
    stubFetch();
    const downloads = installDownloadCapture();
    const user = userEvent.setup();

    // Seed an in-memory project containing a high-entropy noisy multi-frame clip.
    const noisyFrames = [noiseFrame(32, 32, 1, 'noise'), noiseFrame(32, 32, 2, 'noise'), noiseFrame(32, 32, 3, 'noise')];
    useSprite.getState().setName('Noisy Sprite');
    useSprite.getState().setClipsAndAlignment(
      [
        {
          id: 'clip-noisy',
          name: 'sparkle',
          stripAssetId: null,
          requestedCount: 3,
          boxes: [],
          manualBoxes: null,
          frameAssetIds: ['a1', 'a2', 'a3'],
          fps: 12,
          loop: true,
          frames: noisyFrames,
          frameHashes: ['h1', 'h2', 'h3'],
        },
      ],
      { cell: { w: 32, h: 32 }, pivot: { x: 0.5, y: 1 }, horizontal: 'box-center', scaleReference: 'median', padding: 0, baselineOffset: 0 },
      'clip-noisy',
    );
    useSprite.getState().setStep('export');

    workerHarness.current.setHold(true);
    render(<App />);
    expect(await screen.findByTestId('step-export')).toHaveAttribute('data-state', 'ready');

    await user.click(screen.getByTestId('export-download-gif'));

    // While worker is still running, busy state must be visible and controls disabled.
    expect(await screen.findByTestId('export-busy')).toBeInTheDocument();
    expect(screen.getByTestId('export-busy')).toHaveAttribute('data-kind', 'gif');
    expect(exportState().busy).toBe(true);
    expect(exportState().busyKind).toBe('gif');
    expect(screen.getByTestId('export-download-gif')).toBeDisabled();
    expect(screen.getByTestId('export-download-sheet')).toBeDisabled();

    // Release the worker reply and confirm completion & valid GIF output.
    workerHarness.current.releaseNext();
    await waitFor(() => expect(exportState().busy).toBe(false));
    expect(screen.queryByTestId('export-busy')).not.toBeInTheDocument();
    expect(exportState().completed.gif?.name).toBe('noisy-sprite-sparkle.gif');

    const files = await downloads.flush();
    expect(files).toHaveLength(1);
    const decoded = parseGif(files[0]!.bytes);
    expect(decoded.frames).toHaveLength(3);
  });

  it('exports a real saved IndexedDB project after reopening it and respects reordered clips', async () => {
    stubFetch();
    const downloads = installDownloadCapture();
    const user = userEvent.setup();
    render(<App />);

    await user.click(within(await screen.findByTestId('wizard-step-export')).getByRole('button'));
    await user.click(screen.getByTestId('export-load-sample'));
    await waitFor(() => expect(screen.getByTestId('step-export')).toHaveAttribute('data-state', 'ready'));

    // Rename project, move `walk` ahead of `idle`, and save to IndexedDB.
    useSprite.getState().setName('Saved Hero');
    const walkBeforeSave = useSprite.getState().clips.find((c) => c.name === 'walk')!;
    await user.click(screen.getByTestId(`export-clip-up-${walkBeforeSave.id}`));
    expect(exportState().clipOrder).toEqual(['walk', 'idle', 'jump']);

    const saved = await saveCurrentProject();
    expect(saved).not.toBeNull();

    // Clear in-memory project and reopen from IndexedDB.
    useSprite.getState().reset();
    const reopened = await openSavedProject(saved!.id, { makeActive: true });
    expect(reopened.ok).toBe(true);
    useSprite.getState().setStep('export');

    await waitFor(() => expect(studio().project.saved).toBe(true));
    expect(screen.getByTestId('export-project-source')).toHaveTextContent(/saved/i);
    expect(exportState().baseName).toBe('saved-hero');
    expect(exportState().clipOrder).toEqual(['walk', 'idle', 'jump']);

    await user.click(screen.getByTestId('export-download-texturepacker'));
    await waitFor(() => expect(exportState().completed.texturepacker).toBeTruthy());
    const files = await downloads.flush();
    const tp = JSON.parse(new TextDecoder().decode(files[0]!.bytes));
    expect(tp.meta.image).toBe('saved-hero.png');
    expect(Object.keys(tp.frames).slice(0, 4)).toEqual(['walk_0', 'walk_1', 'walk_2', 'walk_3']);
  }, 20_000);

  it('warns when columns change between sheet and JSON downloads so the pair stays consistent', async () => {
    stubFetch();
    installDownloadCapture();
    const user = userEvent.setup();
    render(<App />);

    await user.click(within(await screen.findByTestId('wizard-step-export')).getByRole('button'));
    await user.click(screen.getByTestId('export-load-sample'));
    await waitFor(() => expect(screen.getByTestId('step-export')).toHaveAttribute('data-state', 'ready'));

    await user.click(screen.getByTestId('export-download-sheet'));
    await waitFor(() => expect(exportState().completed.sheet).toBeTruthy());
    expect(exportState().consistentSheetAndJson).toBe(true);

    await user.click(screen.getByTestId('export-columns-preset-6'));
    expect(exportState().consistentSheetAndJson).toBe(false);
    expect(screen.getByTestId('export-consistency-warn')).toBeInTheDocument();

    // Re-downloading sheet under the new column count restores consistency.
    await user.click(screen.getByTestId('export-download-sheet'));
    await waitFor(() => expect(exportState().consistentSheetAndJson).toBe(true));
    expect(screen.queryByTestId('export-consistency-warn')).not.toBeInTheDocument();
  }, 15_000);

  it('surfaces ExportError from the worker honestly and clears the busy state without hanging', async () => {
    stubFetch();
    installDownloadCapture();
    const user = userEvent.setup();

    // Seed a clip whose fps is invalid for export (0) via direct state to trigger a real worker ExportError.
    const frame = noiseFrame(16, 16, 7, 'opaque');
    useSprite.setState({
      name: 'Broken Timing',
      step: 'export',
      clips: [
        {
          id: 'clip-bad',
          name: 'bad',
          stripAssetId: null,
          requestedCount: 1,
          boxes: [],
          manualBoxes: null,
          frameAssetIds: ['a-bad'],
          fps: 0,
          loop: true,
          frames: [frame],
          frameHashes: ['h-bad'],
        },
      ],
      alignment: { cell: { w: 16, h: 16 }, pivot: { x: 0.5, y: 1 }, horizontal: 'box-center', scaleReference: 'median', padding: 0, baselineOffset: 0 },
      preview: { activeClipId: 'clip-bad', fps: 0, loop: true },
    });

    render(<App />);
    expect(await screen.findByTestId('step-export')).toHaveAttribute('data-state', 'ready');

    // Plan reports the ExportError issue up front and disables downloads so invalid data cannot hang.
    expect(screen.getByTestId('export-plan-issue')).toBeInTheDocument();
    expect(exportState().ready).toBe(false);
    expect(screen.getByTestId('export-download-sheet')).toBeDisabled();

    // Also confirm a worker-side ExportError during an export call surfaces in export-error and clears busy.
    const goodFrame = noiseFrame(16, 16, 8, 'opaque');
    useSprite.setState({
      clips: [
        {
          id: 'clip-ok',
          name: 'ok',
          stripAssetId: null,
          requestedCount: 1,
          boxes: [],
          manualBoxes: null,
          frameAssetIds: ['a-ok'],
          fps: 12,
          loop: true,
          frames: [goodFrame],
          frameHashes: ['h-ok'],
        },
      ],
      preview: { activeClipId: 'clip-ok', fps: 12, loop: true },
    });
    await waitFor(() => expect(exportState().ready).toBe(true));

    const failSpy = vi.spyOn(workerHarness.current.client, 'call').mockRejectedValueOnce(
      Object.assign(new Error('Simulated worker failure'), { name: 'ExportError' }),
    );
    await user.click(screen.getByTestId('export-download-gif'));
    expect(await screen.findByTestId('export-error')).toHaveAttribute('data-kind', 'gif');
    expect(screen.getByTestId('export-error')).toHaveTextContent(/ExportError/);
    expect(exportState().busy).toBe(false);
    expect(exportState().error).toMatchObject({ kind: 'gif', name: 'ExportError' });
    failSpy.mockRestore();

    await user.click(screen.getByTestId('export-error-dismiss'));
    expect(screen.queryByTestId('export-error')).not.toBeInTheDocument();
  });
});
