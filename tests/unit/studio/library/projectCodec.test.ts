import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { decodePngBytes, isPng } from '../../../../src/shared/image/decode';
import { rgbaHash } from '../../../../src/shared/image/hash';
import { createImage, type RgbaImage } from '../../../../src/shared/image/rgba';
import {
  deleteStudioDatabase,
  listAssets,
  loadProject,
  newAssetId,
  newClipId,
  newProjectId,
  saveProject,
} from '../../../../src/shared/store';
import {
  decodeLoadedProject,
  encodeSpriteProject,
  readActiveProjectId,
  readAssetHashes,
  readProjects,
  resolveArenaClips,
  toChosenFromLoaded,
} from '../../../../src/studio/library';
import type { ChosenSpriteClip } from '../../../../src/studio/library';
import type { SpriteProjectState } from '../../../../src/studio/sprite/types';
import { inProcessPipelineClient } from '../../../fixtures/pipeline-worker';

function paintedSprite(w: number, h: number, seed: number): RgbaImage {
  const image = createImage(w, h);
  for (let y = 4; y < h - 2; y += 1) {
    for (let x = 4; x < w - 4; x += 1) {
      const i = (y * w + x) * 4;
      image.data[i] = (x * 7 + seed * 19) & 255;
      image.data[i + 1] = (y * 11 + seed * 37) & 255;
      image.data[i + 2] = ((x + y) * 5 + seed * 53) & 255;
      image.data[i + 3] = 255;
    }
  }
  return image;
}

function makeClip(name: string, frameCount = 2): ChosenSpriteClip {
  const frames = Array.from({ length: frameCount }, (_, i) => paintedSprite(32, 32, i + name.length));
  return {
    id: `clip-${name}`,
    name,
    stripAssetId: null,
    requestedCount: frameCount,
    boxes: frames.map((_, i) => ({ x: i * 32, y: 0, w: 32, h: 32 })),
    manualBoxes: null,
    frameAssetIds: frames.map((_, i) => `frame-${name}-${i}`),
    frames,
    frameHashes: frames.map((_, i) => `hash-${name}-${i}`),
    fps: 12,
    loop: true,
  };
}

let client = inProcessPipelineClient();

beforeEach(async () => {
  await deleteStudioDatabase();
  client = inProcessPipelineClient();
});

afterEach(() => {
  client.terminate();
});

describe('projectCodec and §13 readers', () => {
  it('reports empty results without creating the IndexedDB database before any save', async () => {
    expect(await readProjects()).toEqual([]);
    expect(await readActiveProjectId()).toBeNull();
    expect(await readAssetHashes('proj-none')).toMatchObject({ projectId: 'proj-none', found: false, active: false });
    expect(await indexedDB.databases()).toEqual([]);
  });

  it('round-trips anchor, strips (including unclipped), manual boxes, nondefault alignment, preview settings and exact RGBA hashes', async () => {
    const anchorImg = paintedSprite(64, 80, 1);
    const stripImg = paintedSprite(160, 48, 2);
    const extraStripImg = paintedSprite(96, 40, 3);
    const frame0 = paintedSprite(64, 64, 10);
    const frame1 = paintedSprite(64, 64, 11);

    const [anchorHash, stripHash, extraStripHash, frame0Hash, frame1Hash] = await Promise.all([
      rgbaHash(anchorImg),
      rgbaHash(stripImg),
      rgbaHash(extraStripImg),
      rgbaHash(frame0),
      rgbaHash(frame1),
    ]);

    const projectId = newProjectId();
    const anchorAssetId = newAssetId();
    const stripAssetId = newAssetId();
    const extraStripAssetId = newAssetId();
    const clipId = newClipId();
    const frameIds = [newAssetId(), newAssetId()];

    const autoBoxes = [
      { x: 4, y: 4, w: 40, h: 40 },
      { x: 56, y: 4, w: 40, h: 40 },
    ];
    // Reversed & shifted order on purpose so verbatim preservation is proven.
    const manualBoxes = [
      { x: 60, y: 2, w: 44, h: 42 },
      { x: 2, y: 6, w: 38, h: 38 },
    ];

    const state: SpriteProjectState = {
      projectId,
      name: '  Contract Codec Project  ',
      origin: 'new',
      saved: false,
      persisted: false,
      createdAt: null,
      updatedAt: null,
      step: 'preview',
      anchor: {
        assetId: anchorAssetId,
        source: 'upload',
        label: 'fox.png',
        fileName: 'fox.png',
        image: anchorImg,
        hash: anchorHash,
        stats: {
          transparent: 100,
          partial: 0,
          opaque: 5020,
          content: 5020,
          bounds: { x: 4, y: 4, w: 56, h: 74 },
          touchesEdge: false,
        },
        createdAt: 1000,
        approvedAt: 1005,
      },
      anchorApprovals: 2,
      candidate: null,
      strips: [
        {
          assetId: stripAssetId,
          origin: 'upload',
          label: 'walk.png',
          fileName: 'walk.png',
          image: stripImg,
          hash: stripHash,
          requestedCount: 2,
          createdAt: 1010,
        },
        {
          assetId: extraStripAssetId,
          origin: 'sample',
          label: 'unclipped-strip',
          sampleId: 'fox-strip-idle',
          image: extraStripImg,
          hash: extraStripHash,
          requestedCount: 4,
          createdAt: 1020,
        },
      ],
      activeStripId: stripAssetId,
      clips: [
        {
          id: clipId,
          name: 'walk',
          stripAssetId,
          requestedCount: 2,
          boxes: autoBoxes,
          manualBoxes,
          frameAssetIds: frameIds,
          fps: 18,
          loop: false,
          frames: [frame0, frame1],
          frameHashes: [frame0Hash, frame1Hash],
          scale: 0.92,
          referenceHeight: 74,
          footYs: [58, 58],
          outputHeights: [54, 54],
          baselineY: 58,
        },
      ],
      alignment: {
        cell: { w: 64, h: 64 },
        pivot: { x: 0.5, y: 1 },
        horizontal: 'alpha-centroid',
        scaleReference: 'max',
        padding: 8,
        baselineOffset: 5,
      },
      preview: { activeClipId: clipId, fps: 18, loop: false },
    };

    const encoded = await encodeSpriteProject(
      state,
      {
        [stripAssetId]: {
          state: 'ready',
          result: {
            boxes: autoBoxes,
            requested: 2,
            found: 2,
            status: 'match',
            message: '2 of 2 frames',
            rows: 1,
            specksDropped: 1,
            partsMerged: 0,
            strays: 0,
            joinDistance: 12,
            speckArea: 16,
          },
          autoFrames: [],
          autoFrameHashes: [],
          manualBoxes,
          frames: [],
          frameHashes: [],
          alpha: null,
          error: null,
        },
      },
      { background: 'dark', zoom: '2x', showGuides: true, frameIndex: 1 },
      { kind: 'clip', clipId, stripAssetId },
    );

    // Thumbnail is a real nonblank PNG within 256px max edge.
    const thumbBytes = new Uint8Array(await encoded.project.thumbnail.arrayBuffer());
    expect(isPng(thumbBytes)).toBe(true);
    const decodedThumb = decodePngBytes(thumbBytes);
    expect(decodedThumb.width).toBe(64);
    expect(decodedThumb.height).toBe(64);
    expect(await rgbaHash(decodedThumb)).toBe(frame0Hash);

    const saved = await saveProject(encoded.project, { assets: encoded.assets, prune: true, makeActive: true });
    expect(saved.name).toBe('Contract Codec Project');

    // Re-saving unchanged assets skips re-encoding them while preserving every stored asset under prune:true.
    const existing = new Map((await listAssets(projectId)).map((asset) => [asset.id, asset]));
    const reEncoded = await encodeSpriteProject(
      { ...state, name: 'Contract Codec Project', createdAt: saved.createdAt, updatedAt: saved.updatedAt },
      {},
      { background: 'dark', zoom: '2x', showGuides: true, frameIndex: 1 },
      { kind: 'clip', clipId, stripAssetId },
      existing,
    );
    expect(reEncoded.assets).toHaveLength(0);
    await saveProject(reEncoded.project, { assets: reEncoded.assets, prune: true, makeActive: true });

    // Decode back via worker and verify every pixel hash, box, alignment, and preview setting matches.
    const loaded = await loadProject(projectId);
    expect(loaded).toBeDefined();
    expect(loaded!.missingAssetIds).toEqual([]);

    const hydrated = await decodeLoadedProject(loaded!, { client });
    expect(hydrated.missingAssetIds).toEqual([]);
    expect(hydrated.state.projectId).toBe(projectId);
    expect(hydrated.state.name).toBe('Contract Codec Project');
    expect(hydrated.state.step).toBe('preview');
    expect(hydrated.state.anchor?.assetId).toBe(anchorAssetId);
    expect(hydrated.state.anchor?.hash).toBe(anchorHash);
    expect(hydrated.state.anchor?.image.width).toBe(64);
    expect(hydrated.state.anchor?.image.height).toBe(80);
    expect(hydrated.state.strips.map((s) => [s.assetId, s.hash])).toEqual([
      [stripAssetId, stripHash],
      [extraStripAssetId, extraStripHash],
    ]);
    expect(hydrated.state.clips[0]).toMatchObject({
      id: clipId,
      name: 'walk',
      fps: 18,
      loop: false,
      boxes: autoBoxes,
      manualBoxes,
      frameAssetIds: frameIds,
      frameHashes: [frame0Hash, frame1Hash],
      scale: 0.92,
      referenceHeight: 74,
      footYs: [58, 58],
      baselineY: 58,
    });
    expect(hydrated.state.alignment).toEqual(state.alignment);
    expect(hydrated.state.preview).toEqual({ activeClipId: clipId, fps: 18, loop: false });
    expect(hydrated.previewView).toEqual({ background: 'dark', zoom: '2x', showGuides: true, frameIndex: 1 });
    expect(hydrated.editorTarget).toEqual({ kind: 'clip', clipId, stripAssetId });

    // Chosen tool projection preserves hashes and settings.
    const chosen = toChosenFromLoaded(hydrated);
    expect(chosen.source).toBe('saved');
    expect(chosen.anchor?.hash).toBe(anchorHash);
    expect(chosen.clips[0]?.frameHashes).toEqual([frame0Hash, frame1Hash]);

    // §13 readers match live hashes & dimensions.
    expect(await readActiveProjectId()).toBe(projectId);
    const summaries = await readProjects();
    expect(summaries).toHaveLength(1);
    expect(summaries[0]).toMatchObject({
      id: projectId,
      name: 'Contract Codec Project',
      active: true,
      clipCount: 1,
      frameCount: 2,
      alignment: state.alignment,
      preview: { activeClipId: clipId, fps: 18, loop: false },
      thumbnail: { width: 64, height: 64, rgbaHash: frame0Hash },
    });

    const hashes = await readAssetHashes(projectId);
    expect(hashes.found).toBe(true);
    expect(hashes.active).toBe(true);
    expect(hashes.missingAssetIds).toEqual([]);
    expect(hashes.anchor).toMatchObject({ id: anchorAssetId, width: 64, height: 80, rgbaHash: anchorHash });
    expect(hashes.strips.map((s) => [s.id, s.rgbaHash])).toEqual([
      [stripAssetId, stripHash],
      [extraStripAssetId, extraStripHash],
    ]);
    expect(hashes.clips[0]?.frames.map((f) => [f.id, f.rgbaHash])).toEqual([
      [frameIds[0], frame0Hash],
      [frameIds[1], frame1Hash],
    ]);
    expect(hashes.clips[0]?.manualBoxes).toEqual(manualBoxes);
  });

  it('maps Arena clip roles per architecture §14 (run -> run|walk, idle -> idle|first, jump -> jump|first frame of run)', () => {
    const idle = makeClip('idle', 4);
    const walk = makeClip('walk', 4);
    const run = makeClip('run', 4);
    const jump = makeClip('jump', 1);

    // Sample-like project with idle + walk + jump
    const fromSample = resolveArenaClips({ clips: [idle, walk, jump] });
    expect(fromSample.run?.name).toBe('walk');
    expect(fromSample.idle?.name).toBe('idle');
    expect(fromSample.jump?.name).toBe('jump');

    // Project with explicit run and no jump derives a 1-frame jump from run's first frame
    const withRunOnly = resolveArenaClips({ clips: [run, idle] });
    expect(withRunOnly.run?.name).toBe('run');
    expect(withRunOnly.idle?.name).toBe('idle');
    expect(withRunOnly.jump?.frames).toHaveLength(1);
    expect(withRunOnly.jump?.frameHashes).toEqual([run.frameHashes[0]]);
    expect(withRunOnly.jump?.loop).toBe(false);

    // Custom single clip falls back gracefully for all three roles
    const custom = makeClip('hop', 3);
    const fromCustom = resolveArenaClips({ clips: [custom] });
    expect(fromCustom.run?.name).toBe('hop');
    expect(fromCustom.idle?.name).toBe('hop');
    expect(fromCustom.jump?.frames).toHaveLength(1);
    expect(fromCustom.jump?.frameHashes).toEqual([custom.frameHashes[0]]);
  });
});
