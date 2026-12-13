import crypto from 'node:crypto';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { alphaBounds, footRow } from '../../../../src/shared/pipeline/alpha';
import type { WorkerClient } from '../../../../src/shared/pipeline/workers';
import { loadManifest, parseManifest } from '../../../../src/studio/samples/manifest';
import {
  buildSampleSpriteProject,
  JUMP_SOURCE_FRAME,
  type SampleSpriteProject,
} from '../../../../src/studio/samples/sampleProject';
import { inProcessPipelineClient, stubDemoFetch } from '../../../fixtures/pipeline-worker';
import { readPng } from '../../../fixtures/synthetic';

afterEach(() => {
  vi.unstubAllGlobals();
});

const demo = (name: string) => readPng(path.resolve(__dirname, '../../../../public/demo', name));
const sha = (data: Uint8ClampedArray) => crypto.createHash('sha256').update(Buffer.from(data)).digest('hex');

// Figure boxes of the committed strips, from the independent flood-fill oracle in tests/unit/shared/pipeline/slice-demo.test.ts.
const WALK_BOXES = [
  { x: 91, y: 18, w: 395, h: 636 },
  { x: 575, y: 18, w: 364, h: 636 },
  { x: 1054, y: 20, w: 382, h: 634 },
  { x: 1540, y: 18, w: 359, h: 636 },
];
const IDLE_BOXES = [
  { x: 59, y: 15, w: 426, h: 657 },
  { x: 557, y: 15, w: 421, h: 653 },
  { x: 1056, y: 15, w: 415, h: 653 },
  { x: 1548, y: 19, w: 418, h: 652 },
];

let built: Promise<{ project: SampleSpriteProject; urls: string[] }> | undefined;
function buildOnce() {
  built ??= (async () => {
    const { urls } = stubDemoFetch();
    const client = inProcessPipelineClient();
    const manifest = await loadManifest();
    const project = await buildSampleSpriteProject({ manifest, client });
    client.terminate();
    return { project, urls: urls.filter((url) => !url.endsWith('manifest.json')) };
  })();
  return built;
}

describe('buildSampleSpriteProject', () => {
  it('builds idle (4 frames, 8 fps), walk (4 frames, 12 fps) and jump (1 frame) from the local sample strips', async () => {
    const { project } = await buildOnce();
    expect(project.name).toBe('Fox Mechanic sample');
    expect(project.clips.map((clip) => [clip.name, clip.frames.length, clip.fps, clip.loop, clip.requestedCount])).toEqual([
      ['idle', 4, 8, true, 4],
      ['walk', 4, 12, true, 4],
      ['jump', 1, 12, true, 1],
    ]);
    for (const clip of project.clips) expect(clip.frameAssetIds).toHaveLength(clip.frames.length);
  }, 30_000);

  it('reads only the three local sample files, relative to the document', async () => {
    const { urls } = await buildOnce();
    expect(urls.sort()).toEqual(['demo/fox-anchor.png', 'demo/fox-strip-idle.png', 'demo/fox-strip-walk.png']);
  }, 30_000);

  it('slices by alpha components: the stored boxes are the figures the independent oracle finds', async () => {
    const { project } = await buildOnce();
    const [idle, walk, jump] = project.clips;
    expect(idle!.boxes).toEqual(IDLE_BOXES);
    expect(walk!.boxes).toEqual(WALK_BOXES);
    expect(jump!.boxes).toEqual([WALK_BOXES[JUMP_SOURCE_FRAME]]);
    expect(idle!.manualBoxes).toBeNull();
  }, 30_000);

  it('keeps the untouched anchor and strips, identified by the hash of their native RGBA bytes', async () => {
    const { project } = await buildOnce();
    const anchor = demo('fox-anchor.png');
    expect(project.anchor.sampleId).toBe('fox-anchor');
    expect([project.anchor.image.width, project.anchor.image.height]).toEqual([anchor.width, anchor.height]);
    expect(project.anchor.hash).toBe(sha(anchor.data));
    expect(project.anchor.visibleHeight).toBe(alphaBounds(anchor)!.h);
    expect(project.strips.map((strip) => strip.sampleId)).toEqual(['fox-strip-idle', 'fox-strip-walk']);
    for (const strip of project.strips) {
      const file = strip.sampleId === 'fox-strip-idle' ? 'fox-strip-idle.png' : 'fox-strip-walk.png';
      expect(strip.hash).toBe(sha(demo(file).data));
    }
    const [idle, walk, jump] = project.clips;
    expect(idle!.stripAssetId).toBe(project.strips[0]!.assetId);
    expect(walk!.stripAssetId).toBe(project.strips[1]!.assetId);
    expect(jump!.stripAssetId).toBe(walk!.stripAssetId);
  }, 30_000);

  it('aligns every frame onto one shared cell with one foot row and the anchor height', async () => {
    const { project } = await buildOnce();
    const cell = project.alignment.cell!;
    expect(cell.w % 16).toBe(0);
    expect(cell.h % 16).toBe(0);
    expect(project.alignment.pivot).toEqual({ x: 0.5, y: 1 });
    const feet = new Set<number>();
    for (const clip of project.clips) {
      for (const frame of clip.frames) {
        expect([frame.width, frame.height]).toEqual([cell.w, cell.h]);
        feet.add(footRow(frame));
      }
      expect(Math.abs(clip.scale * clip.referenceHeight - project.anchor.visibleHeight)).toBeLessThan(1e-6);
    }
    expect(feet.size).toBe(1);
    const heights = project.clips[1]!.frames.map((frame) => alphaBounds(frame)!.h);
    for (const h of heights) expect(Math.abs(h - project.anchor.visibleHeight)).toBeLessThanOrEqual(15);
  }, 30_000);

  it('takes the jump frame from the aligned walk strip as its own frame asset', async () => {
    const { project } = await buildOnce();
    const [, walk, jump] = project.clips;
    expect(Buffer.from(jump!.frames[0]!.data).equals(Buffer.from(walk!.frames[JUMP_SOURCE_FRAME]!.data))).toBe(true);
    expect(jump!.frames[0]!.data.buffer).not.toBe(walk!.frames[JUMP_SOURCE_FRAME]!.data.buffer);
    expect(jump!.frameHashes[0]).toBe(walk!.frameHashes[JUMP_SOURCE_FRAME]);
    expect(jump!.frameAssetIds[0]).not.toBe(walk!.frameAssetIds[JUMP_SOURCE_FRAME]);
  }, 30_000);

  it('records the SHA-256 of every aligned frame and mints unique ids shaped like the store records', async () => {
    const { project } = await buildOnce();
    for (const clip of project.clips) {
      expect(clip.frameHashes).toEqual(clip.frames.map((frame) => sha(frame.data)));
    }
    const walkHashes = project.clips[1]!.frameHashes;
    expect(new Set(walkHashes).size).toBe(4);
    const ids = [
      project.id,
      project.anchor.assetId,
      ...project.strips.map((strip) => strip.assetId),
      ...project.clips.flatMap((clip) => [clip.id, ...clip.frameAssetIds]),
    ];
    expect(new Set(ids).size).toBe(ids.length);
    expect(project.preview.activeClipId).toBe(project.clips[0]!.id);
    expect(project.preview).toMatchObject({ fps: 8, loop: true });
  }, 30_000);
});

describe('buildSampleSpriteProject failures and ownership', () => {
  it('reports a strip whose figures do not match the manifest frame count instead of padding it', async () => {
    stubDemoFetch();
    const manifest = await loadManifest();
    const wrong = JSON.parse(JSON.stringify(manifest)) as ReturnType<typeof parseManifest>;
    wrong.assets.find((asset) => asset.id === 'fox-strip-idle')!.frameCount = 5;
    await expect(buildSampleSpriteProject({ manifest: wrong, client: inProcessPipelineClient() })).rejects.toThrow(
      /fox-strip-idle has 4 figures.*lists 5/,
    );
  }, 30_000);

  it('names the file when a sample cannot be fetched', async () => {
    const manifest = await (async () => {
      stubDemoFetch();
      return loadManifest();
    })();
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response('gone', { status: 404 }))));
    await expect(buildSampleSpriteProject({ manifest, client: inProcessPipelineClient() })).rejects.toThrow(
      /demo\/fox-anchor\.png.*HTTP 404/,
    );
  });

  it('rejects a manifest that lacks the sample strips', async () => {
    stubDemoFetch();
    const manifest = await loadManifest();
    const cut = { ...manifest, assets: manifest.assets.filter((asset) => asset.id !== 'fox-strip-walk') };
    await expect(buildSampleSpriteProject({ manifest: cut, client: inProcessPipelineClient() })).rejects.toThrow(/fox-strip-walk/);
  });

  it('leaves a client it was given running, and ends the worker it started itself', async () => {
    stubDemoFetch();
    const manifest = await loadManifest();
    const given = inProcessPipelineClient();
    const terminate = vi.spyOn(given, 'terminate');
    await expect(buildSampleSpriteProject({ manifest: { ...manifest, assets: [] }, client: given })).rejects.toThrow();
    expect(terminate).not.toHaveBeenCalled();
    given.terminate();

    const owned = inProcessPipelineClient();
    const ownedTerminate = vi.spyOn(owned, 'terminate');
    const factory = vi.fn((): WorkerClient => owned);
    await expect(buildSampleSpriteProject({ manifest: { ...manifest, assets: [] }, createClient: factory })).rejects.toThrow();
    expect(factory).toHaveBeenCalledTimes(1);
    expect(ownedTerminate).toHaveBeenCalledTimes(1);
  });
});
