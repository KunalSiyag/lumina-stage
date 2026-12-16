import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../../src/shared/pipeline/workers', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../../../src/shared/pipeline/workers')>();
  const { inProcessPipelineClient: client } = await import('../../../fixtures/pipeline-worker');
  return { ...original, createPipelineClient: () => client() };
});

import { parallaxSnapshot } from '../../../../src/studio/parallax/parallaxAutomation';
import { MEADOW_SCENE_ID, resetParallax, useParallax } from '../../../../src/studio/parallax/parallaxStore';
import { stubParallaxFetch } from './helpers';

const setsManifest = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../../public/sets/manifest.json'), 'utf8')) as {
  sets: { id: string; zMin: number; zMax: number; width: number; height: number }[];
};
const stageById = new Map<string, { zMin: number; zMax: number; width: number; height: number }>(
  setsManifest.sets.map((set) => [set.id, set]),
);
const STAGE_IDS = setsManifest.sets.map((set) => set.id);

type Snapshot = ReturnType<typeof parallaxSnapshot>;

const studioParallax = (): Snapshot => parallaxSnapshot();

async function until(condition: () => boolean, timeoutMs = 30_000): Promise<void> {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeoutMs) throw new Error('Timed out waiting for the parallax store.');
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
}

async function ready(timeoutMs = 30_000): Promise<void> {
  await until(() => useParallax.getState().status === 'ready', timeoutMs);
}

beforeEach(() => {
  resetParallax();
  stubParallaxFetch();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('parallax store keyless scene flow', () => {
  it('lists the meadow plus the five stage scenes and splits the meadow into ordered feathered layers', async () => {
    await useParallax.getState().loadScenes();
    await ready();

    const state = useParallax.getState();
    expect(state.sceneId).toBe(MEADOW_SCENE_ID);
    expect(state.scenes.map((scene) => scene.id)).toEqual([MEADOW_SCENE_ID, ...STAGE_IDS]);
    expect(state.error).toBeNull();
    expect(state.layers).toHaveLength(4);

    const snap = studioParallax();
    expect(snap.scene).toMatchObject({
      id: MEADOW_SCENE_ID,
      source: 'sample',
      sourceWidth: 1672,
      sourceHeight: 941,
      depthMode: 'gray8',
      zMin: 0,
      zMax: 1,
      bands: 4,
      feather: 4,
      nonemptyLayers: snap.scene!.layerCount,
    });
    expect(snap.scene!.nonemptyLayers).toBeGreaterThanOrEqual(3);

    for (const [index, layer] of snap.layers.entries()) {
      expect(layer.index).toBe(index);
      expect(layer.width).toBe(1672);
      expect(layer.height).toBe(941);
      expect(layer.visible).toBe(true);
      expect(layer.transform).toEqual({ x: 0, y: 0 });
    }
    // Near-to-far ordering with the map's own scale, and full coverage across the bands.
    for (let i = 1; i < snap.layers.length; i += 1) {
      expect(snap.layers[i]!.near).toBeGreaterThanOrEqual(snap.layers[i - 1]!.far);
    }
    expect(snap.layers[0]!.near).toBeCloseTo(0, 5);
    expect(snap.layers[3]!.far).toBeCloseTo(1, 5);
    const coverage = snap.layers.reduce((total, layer) => total + layer.coverage, 0);
    expect(coverage).toBeCloseTo(1, 5);
  }, 45_000);

  it('requests exactly the meadow pair when splitting the sample scene', async () => {
    const { urls } = stubParallaxFetch();
    await useParallax.getState().loadScenes();
    await ready();
    expect(urls).toEqual(expect.arrayContaining(['demo/scene-meadow.png', 'demo/scene-meadow-depth.png']));
    expect(urls.filter((url) => !url.startsWith('demo/') && url !== 'sets/manifest.json')).toEqual([]);
  }, 45_000);

  it('splits all five stage scenes locally and switching replaces the previous layers', async () => {
    await useParallax.getState().loadScenes();
    await ready();

    for (const id of STAGE_IDS) {
      await useParallax.getState().loadScene(id);
      await ready();
      const state = useParallax.getState();
      const expected = stageById.get(id)!;
      expect(state.sceneId).toBe(id);
      expect(state.sourceWidth).toBe(expected.width);
      expect(state.sourceHeight).toBe(expected.height);
      // Replaced, never appended: exactly one layer per band.
      expect(state.layers).toHaveLength(4);
      const snap = studioParallax();
      expect(snap.scene).toMatchObject({ id, source: 'stage', depthMode: 'rgb24', zMin: expected.zMin, zMax: expected.zMax });
      expect(snap.scene!.nonemptyLayers).toBeGreaterThanOrEqual(3);
      expect(snap.layers[0]!.near).toBeCloseTo(expected.zMin, 5);
      expect(snap.layers[0]!.width).toBe(expected.width);
    }

    // Returning to the meadow replaces the stage layers rather than keeping them around.
    await useParallax.getState().loadScene(MEADOW_SCENE_ID);
    await ready();
    expect(studioParallax().scene).toMatchObject({ id: MEADOW_SCENE_ID, sourceWidth: 1672 });
    expect(useParallax.getState().layers).toHaveLength(4);
  }, 120_000);

  it('re-splits locally when the band count or feather changes', async () => {
    await useParallax.getState().loadScenes();
    await ready();

    useParallax.getState().setBands(6);
    await ready();
    expect(useParallax.getState().layers).toHaveLength(6);
    expect(studioParallax().split.bands).toBe(6);

    useParallax.getState().setFeather(0);
    await ready();
    const snap = studioParallax();
    expect(snap.split).toEqual({ bands: 6, feather: 0 });
    expect(snap.layers).toHaveLength(6);
    expect(snap.scene!.nonemptyLayers).toBeGreaterThanOrEqual(3);
  }, 60_000);

  it('drives differential pointer parallax and restores neutral at the centre', async () => {
    await useParallax.getState().loadScenes();
    await ready();

    useParallax.getState().setPointer(0.7, 0.5, true);
    let snap = studioParallax();
    const near = snap.layers[0]!;
    const far = snap.layers[snap.layers.length - 1]!;
    expect(Math.abs(near.transform.x)).toBeGreaterThan(Math.abs(far.transform.x));
    expect(Math.abs(near.transform.y)).toBeGreaterThan(Math.abs(far.transform.y));
    expect(Math.abs(near.transform.x)).toBeGreaterThan(0);
    expect(Math.abs(far.transform.x)).toBeGreaterThan(0);
    expect(snap.pointer).toEqual({ x: 0.7, y: 0.5, inside: true });

    useParallax.getState().setPointer(0, 0, true);
    snap = studioParallax();
    for (const layer of snap.layers) expect(layer.transform).toEqual({ x: 0, y: 0 });
  }, 45_000);

  it('toggles one layer without touching the others', async () => {
    await useParallax.getState().loadScenes();
    await ready();

    useParallax.getState().toggleLayer(2);
    const snap = studioParallax();
    expect(snap.layers.map((layer) => layer.visible)).toEqual([true, true, false, true]);
  }, 45_000);

  it('reports a missing scene honestly instead of guessing', async () => {
    await useParallax.getState().loadScenes();
    await ready();

    await useParallax.getState().loadScene('not-a-scene');
    const state = useParallax.getState();
    expect(state.status).toBe('error');
    expect(state.error).toMatch(/not-a-scene/);
    expect(state.layers).toEqual([]);
    expect(studioParallax().layers).toEqual([]);
  }, 30_000);
});
