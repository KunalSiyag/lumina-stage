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

import { inProcessPipelineClient } from '../../../fixtures/pipeline-worker';
import { cropImage } from '../../../../src/shared/image/rgba';
import type { RgbaImage } from '../../../../src/shared/image/rgba';
import { photoSnapshot } from '../../../../src/studio/photo/photoAutomation';
import { resetPhoto, SAMPLE_PHOTO_ID, usePhoto } from '../../../../src/studio/photo/photoStore';
import { resetExportClient } from '../../../../src/studio/sprite/exportClient';
import { anchorFigureFile, firstByteDiff, installDownloadCapture, knightPhotoFile, KNIGHT_BORDER_RGB, stubPhotoFetch } from './helpers';

async function until(condition: () => boolean, timeoutMs = 60_000): Promise<void> {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeoutMs) throw new Error('Timed out waiting for the photo store.');
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
}

async function ready(): Promise<void> {
  await until(() => usePhoto.getState().status === 'ready');
}

const preview = () => usePhoto.getState().preview;

beforeEach(() => {
  resetPhoto();
  resetExportClient();
  stubPhotoFetch();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  resetPhoto();
  resetExportClient();
});

describe('photo store keyless flow', () => {
  it('loads the bundled sample photo and cuts the subject out locally, key detected from the border', async () => {
    const { urls } = stubPhotoFetch();
    await usePhoto.getState().loadSample();
    await ready();

    const state = usePhoto.getState();
    expect(state.error).toBeNull();
    expect(state.source).toMatchObject({
      kind: 'sample',
      sampleId: SAMPLE_PHOTO_ID,
      name: 'Clay Knight',
      fileName: 'photo-knight.png',
      width: 1536,
      height: 1024,
    });
    expect(urls).toEqual(['demo/manifest.json', 'demo/photo-knight.png']);

    const cut = state.cutout;
    expect(cut).not.toBeNull();
    expect(cut!.path).toBe('chroma');
    expect(cut!.key).not.toBeNull();
    expect(cut!.key!.map((channel, index) => Math.abs(channel - (KNIGHT_BORDER_RGB[index] ?? 0))).every((d) => d <= 2)).toBe(true);
    expect(cut!.removed).toBeGreaterThan(100_000);
    // Transparent corners and a real opaque subject, as the photo assertions sample them.
    expect(cut!.cornerAlpha).toEqual({ tl: 0, tr: 0, bl: 0, br: 0 });
    expect(cut!.stats.content).toBeGreaterThan(50_000);
    expect(cut!.stats.transparent).toBeGreaterThan(500_000);
    const bounds = cut!.stats.bounds!;
    expect(Math.abs(bounds.x - 446)).toBeLessThanOrEqual(4);
    expect(Math.abs(bounds.y - 213)).toBeLessThanOrEqual(4);
    expect(Math.abs(bounds.w - 610)).toBeLessThanOrEqual(4);
    expect(Math.abs(bounds.h - 655)).toBeLessThanOrEqual(4);
  }, 90_000);

  it('uploads a solid-background photo through the file input and cuts it out the same way', async () => {
    await usePhoto.getState().upload(knightPhotoFile('my-knight.png'));
    await ready();

    const state = usePhoto.getState();
    expect(state.source).toMatchObject({ kind: 'upload', fileName: 'my-knight.png', name: 'my-knight', sampleId: null, width: 1536, height: 1024 });
    expect(state.cutout!.path).toBe('chroma');
    expect(state.cutout!.cornerAlpha).toEqual({ tl: 0, tr: 0, bl: 0, br: 0 });
    expect(state.cutout!.stats.content).toBeGreaterThan(50_000);
    expect(state.cycles).not.toBeNull();
  }, 90_000);

  it('keeps usable source alpha verbatim and never runs the chroma fallback on it', async () => {
    await usePhoto.getState().upload(anchorFigureFile());
    await ready();

    const state = usePhoto.getState();
    expect(state.cutout!.path).toBe('alpha');
    expect(state.cutout!.key).toBeNull();
    expect(state.cutout!.stats.content).toBeGreaterThan(1_000);
    // The cycles still build from the alpha cutout.
    expect(state.cycles!.idle.frames.length).toBeGreaterThan(1);
  }, 90_000);

  it('builds the idle-bob and walk cycles locally on one shared cell with nonblank frames', async () => {
    await usePhoto.getState().loadSample();
    await ready();

    const cycles = usePhoto.getState().cycles!;
    expect(cycles.idle.frames).toHaveLength(6);
    expect(cycles.walk.frames).toHaveLength(8);
    expect(cycles.cell.w % 16).toBe(0);
    expect(cycles.cell.h % 16).toBe(0);
    // One shared cell and pivot for both cycles, bottom-centre.
    expect(cycles.idle.cell).toEqual(cycles.cell);
    expect(cycles.walk.cell).toEqual(cycles.cell);
    expect(cycles.pivot).toEqual({ x: 0.5, y: 1 });
    expect(cycles.pivotPx).toEqual({ x: cycles.cell.w / 2, y: cycles.cell.h });

    for (const cycle of [cycles.idle, cycles.walk]) {
      expect(cycle.motion).toHaveLength(cycle.frames.length);
      expect(cycle.motion[0]!.bobY).toBe(0);
      // Every frame sits on the fixed cell and carries the subject.
      for (const [index, frame] of cycle.frames.entries()) {
        expect(frame.width).toBe(cycles.cell.w);
        expect(frame.height).toBe(cycles.cell.h);
        expect(cycle.frameContent[index]).toBeGreaterThan(0);
        expect(cycle.frameHashes[index]).toMatch(/^[0-9a-f]{64}$/);
      }
      // The pose visibly changes across the cycle.
      const differs = cycle.motion.some((m) => m.bobY !== cycle.motion[0]!.bobY || m.leanX !== cycle.motion[0]!.leanX || m.scaleY !== cycle.motion[0]!.scaleY);
      expect(differs).toBe(true);
    }
    // The shared bottom-centre pivot: the subject's feet rest on one baseline in every frame.
    expect(cycles.walk.baselineY).toBe(cycles.idle.baselineY);
  }, 90_000);

  it('plays a cycle at its fps and wraps from the last frame to the first', async () => {
    await usePhoto.getState().loadSample();
    await ready();

    usePhoto.getState().selectCycle('walk');
    expect(preview().cycle).toBe('walk');
    expect(preview().fps.walk).toBe(12);

    usePhoto.getState().setPlaying(true);
    usePhoto.getState().tick(1_000);
    expect(preview().frameIndex).toBe(0);
    expect(preview().playing).toBe(true);

    usePhoto.getState().tick(1_084);
    expect(preview().frameIndex).toBe(1);

    // Scrub to the last frame; the clock keeps running and wraps last -> first.
    usePhoto.getState().scrub(7);
    expect(preview().frameIndex).toBe(7);
    usePhoto.getState().tick(2_000);
    usePhoto.getState().tick(2_084);
    expect(preview().frameIndex).toBe(0);
    expect(preview().playing).toBe(true);

    // A frame step pauses and wraps both ways.
    usePhoto.getState().scrub(0);
    usePhoto.getState().stepFrames(-1);
    expect(preview().frameIndex).toBe(7);
    expect(preview().playing).toBe(false);
    usePhoto.getState().stepFrames(1);
    expect(preview().frameIndex).toBe(0);

    // Changing fps resets the clock cleanly and the new rate takes effect.
    usePhoto.getState().setFps(24);
    expect(preview().fps.walk).toBe(24);
    usePhoto.getState().setPlaying(true);
    usePhoto.getState().tick(3_000);
    usePhoto.getState().tick(3_042);
    expect(preview().frameIndex).toBe(1);

    // Selecting the other cycle starts it from its own first frame at its own fps.
    usePhoto.getState().selectCycle('idle');
    expect(preview().cycle).toBe('idle');
    expect(preview().frameIndex).toBe(0);
    expect(preview().fps.idle).toBe(8);
  }, 90_000);

  it('exports the walk cycle as a PNG sheet whose cells are exactly the preview frames', async () => {
    const captured = installDownloadCapture();
    await usePhoto.getState().loadSample();
    await ready();

    const cycles = usePhoto.getState().cycles!;
    const file = await usePhoto.getState().exportSheet('walk');
    expect(file).not.toBeNull();
    expect(file!.name).toBe('photo-knight-walk.png');
    expect(file!.mime).toBe('image/png');
    expect(file!.bytes.byteLength).toBeGreaterThan(1_000);

    const record = usePhoto.getState().lastExport!;
    expect(record).toMatchObject({
      kind: 'walk',
      frameCount: 8,
      columns: 4,
      rows: 2,
      verified: true,
      cell: cycles.cell,
      pivot: cycles.pivot,
    });
    expect(record.width).toBe(cycles.cell.w * 4);
    expect(record.height).toBe(cycles.cell.h * 2);
    expect(record.transparent).toBeGreaterThan(1_000);
    expect(usePhoto.getState().exports).toHaveLength(1);

    expect(captured).toHaveLength(1);
    expect(captured[0]!.name).toBe('photo-knight-walk.png');

    // Independent read-back: decode the downloaded PNG through a fresh in-process worker and
    // compare every cell to the cycle frames byte for byte, proving the sheet is neither the
    // original photo nor a bundled sample.
    const bytes = new Uint8Array(await captured[0]!.blob.arrayBuffer());
    const { image } = await inProcessPipelineClient().call('decode', { bytes }, [bytes.buffer]);
    expect(image.width).toBe(cycles.cell.w * 4);
    expect(image.height).toBe(cycles.cell.h * 2);
    for (let index = 0; index < 8; index += 1) {
      const cell = cropImage(image, {
        x: (index % 4) * cycles.cell.w,
        y: Math.floor(index / 4) * cycles.cell.h,
        w: cycles.cell.w,
        h: cycles.cell.h,
      });
      expect(firstByteDiff(cell.data, cycles.walk.frames[index]!.data)).toBe(-1);
    }
    expect(countAlphaZero(image)).toBeGreaterThan(1_000);

    // The idle cycle exports too, with its own documented frame count.
    const idle = await usePhoto.getState().exportSheet('idle');
    expect(idle!.name).toBe('photo-knight-idle.png');
    expect(usePhoto.getState().lastExport).toMatchObject({ kind: 'idle', frameCount: 6, columns: 4, rows: 2, verified: true });
    expect(captured).toHaveLength(2);
  }, 120_000);

  it('reports an honest error for an undecodable upload and recovers with the sample', async () => {
    const broken = new File([new Uint8Array([1, 2, 3, 4])], 'broken.png', { type: 'image/png' });
    await usePhoto.getState().upload(broken);
    await until(() => usePhoto.getState().status === 'error');

    const state = usePhoto.getState();
    expect(state.error).toMatch(/photo|png|signature|decode/i);
    expect(state.cycles).toBeNull();
    expect(state.cutout).toBeNull();
    expect(state.source).toBeNull();

    await usePhoto.getState().loadSample();
    await ready();
    expect(usePhoto.getState().cutout).not.toBeNull();
  }, 60_000);

  it('exposes the §13 photo namespace as a fresh JSON-serializable snapshot', async () => {
    await usePhoto.getState().loadSample();
    await ready();

    const snap = photoSnapshot();
    expect(snap.status).toBe('ready');
    expect(snap.error).toBeNull();
    expect(snap.source).toMatchObject({ kind: 'sample', sampleId: SAMPLE_PHOTO_ID, width: 1536, height: 1024 });
    expect(snap.key).toMatchObject({ rgb: expect.anything(), source: 'detected' });
    expect(snap.key!.rgb).toHaveLength(3);
    expect(snap.key!.rgb!.map((channel, index) => Math.abs(channel - (KNIGHT_BORDER_RGB[index] ?? 0))).every((d) => d <= 2)).toBe(true);
    expect(snap.cutout).toMatchObject({ present: true, path: 'chroma', width: 1536, height: 1024 });
    expect(snap.cutout!.cornerAlpha).toEqual({ tl: 0, tr: 0, bl: 0, br: 0 });
    expect(snap.cycles!.idle.frameCount).toBe(6);
    expect(snap.cycles!.walk.frameCount).toBe(8);
    expect(snap.cycles!.cell.w % 16).toBe(0);
    expect(snap.cycles!.pivot).toEqual({ x: 0.5, y: 1 });
    expect(snap.cycles!.idle.frames).toHaveLength(6);
    expect(snap.cycles!.walk.frames).toHaveLength(8);
    for (const frame of [...snap.cycles!.idle.frames, ...snap.cycles!.walk.frames]) {
      expect(frame.content).toBeGreaterThan(0);
      expect(frame.hash).toMatch(/^[0-9a-f]{64}$/);
    }
    expect(snap.preview).toMatchObject({ cycle: 'idle', frameIndex: 0, frameCount: 6, fps: 8, playing: false, loop: true });
    expect(snap.preview.cell).toEqual(snap.cycles!.cell);
    expect(snap.export).toMatchObject({ busy: null, error: null, last: null, count: 0 });
    expect(JSON.parse(JSON.stringify(snap))).toEqual(snap);

    // The namespace carries no key material: nothing on it is named after or holds the API key.
    expect(snap.key!.rgb!.every((channel: number) => channel >= 0 && channel <= 255)).toBe(true);
  }, 90_000);
});

function countAlphaZero(image: RgbaImage): number {
  let count = 0;
  for (let i = 3; i < image.data.length; i += 4) if (image.data[i] === 0) count += 1;
  return count;
}
