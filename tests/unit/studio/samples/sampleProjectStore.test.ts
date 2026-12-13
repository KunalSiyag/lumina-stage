import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSampleProject, spriteProjectSnapshot } from '../../../../src/studio/samples/sampleProjectStore';
import { samplesSnapshot, useSamples } from '../../../../src/studio/samples/samplesStore';
import { stubDemoFetch } from '../../../fixtures/pipeline-worker';

vi.mock('../../../../src/shared/pipeline/workers', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../../../src/shared/pipeline/workers')>();
  const { inProcessPipelineClient: client } = await import('../../../fixtures/pipeline-worker');
  return { ...original, createPipelineClient: () => client() };
});

beforeEach(() => {
  useSamples.setState({ status: 'idle', error: null, manifest: null, selectedId: null, filter: 'all', images: {} });
  useSampleProject.setState({ status: 'idle', error: null, project: null });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const fileCalls = (urls: string[]) => urls.filter((url) => url.endsWith('.png')).sort();

describe('shared sample project store', () => {
  it('builds once for concurrent callers and hands every tool the same in-memory object', async () => {
    const { urls } = stubDemoFetch();
    const store = useSampleProject.getState();
    const [a, b] = await Promise.all([store.ensure(), useSampleProject.getState().ensure()]);
    expect(a).toBe(b);
    expect(useSampleProject.getState()).toMatchObject({ status: 'ready', error: null });
    expect(await useSampleProject.getState().ensure()).toBe(a);
    expect(fileCalls(urls)).toEqual(['demo/fox-anchor.png', 'demo/fox-strip-idle.png', 'demo/fox-strip-walk.png']);
    expect(urls.filter((url) => url.endsWith('manifest.json'))).toHaveLength(1);
  }, 30_000);

  it('shares the manifest request with the sample library while it is still loading', async () => {
    const { urls } = stubDemoFetch();
    const loading = useSamples.getState().load();
    const project = await useSampleProject.getState().ensure();
    await loading;
    expect(project.clips.map((clip) => clip.name)).toEqual(['idle', 'walk', 'jump']);
    expect(urls.filter((url) => url.endsWith('manifest.json'))).toHaveLength(1);
  }, 30_000);

  it('reports a failed build, keeps no half project and builds again on the next call', async () => {
    const { fetchMock } = stubDemoFetch();
    const real = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation((input: string | URL | Request) =>
      String(input).endsWith('fox-anchor.png') ? Promise.resolve(new Response('gone', { status: 404 })) : real(input),
    );
    await expect(useSampleProject.getState().ensure()).rejects.toThrow(/fox-anchor\.png.*HTTP 404/);
    expect(useSampleProject.getState()).toMatchObject({ status: 'error', project: null });
    expect(useSampleProject.getState().error).toMatch(/HTTP 404/);
    expect(spriteProjectSnapshot()).toMatchObject({ status: 'error', clipCount: 0, anchor: null });

    fetchMock.mockImplementation(real);
    await expect(useSampleProject.getState().ensure()).resolves.toMatchObject({ name: 'Fox Mechanic sample' });
    expect(useSampleProject.getState()).toMatchObject({ status: 'ready', error: null });
  }, 30_000);

  it('fails with the manifest error when the sample library cannot load', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response('no', { status: 500 }))));
    await expect(useSampleProject.getState().ensure()).rejects.toThrow(/HTTP 500/);
    expect(useSampleProject.getState().status).toBe('error');
  });

  it('exposes a JSON snapshot with ids, hashes and settings but no pixel data', async () => {
    stubDemoFetch();
    const project = await useSampleProject.getState().ensure();
    const snapshot = JSON.parse(JSON.stringify(spriteProjectSnapshot())) as ReturnType<typeof spriteProjectSnapshot>;
    expect(snapshot).toMatchObject({
      status: 'ready',
      storage: 'memory',
      id: project.id,
      name: 'Fox Mechanic sample',
      clipCount: 3,
      frameCount: 9,
      pivot: { x: 0.5, y: 1 },
      anchor: { sampleId: 'fox-anchor', width: 702, height: 768 },
    });
    expect(snapshot.cell).toEqual(project.alignment.cell);
    expect(snapshot.clips.map((clip) => [clip.name, clip.frameCount, clip.fps])).toEqual([
      ['idle', 4, 8],
      ['walk', 4, 12],
      ['jump', 1, 12],
    ]);
    expect(snapshot.clips.every((clip) => clip.frameHashes.length === clip.frameCount)).toBe(true);
    expect(JSON.stringify(snapshot).length).toBeLessThan(20_000);
  }, 30_000);
});

describe('sample library snapshot', () => {
  it('lists the seven tools and the pixel pass, each with the sample assets it opens with', async () => {
    stubDemoFetch();
    await useSamples.getState().load();
    const { consumers, count } = samplesSnapshot();
    expect(count).toBe(10);
    const bySlug = Object.fromEntries(consumers.map((entry) => [entry.slug, entry]));
    for (const slug of ['sprites', 'relight', 'arena', 'tiles', 'parallax', 'turnaround', 'photo']) {
      expect(bySlug[slug]?.assetIds.length, slug).toBeGreaterThan(0);
      expect(bySlug[slug]?.path).toBe(`/${slug}`);
    }
    expect(bySlug.sprites).toMatchObject({ label: 'Sprite Generator', assetIds: ['fox-anchor', 'fox-strip-idle', 'fox-strip-walk'] });
    expect(bySlug.relight?.assetIds).toEqual(['fox-anchor', 'fox-normal']);
    expect(bySlug.pixel).toMatchObject({ label: 'Pixel Pass', path: null, assetIds: ['mushroom-wizard'] });
  });

  it('is empty until the manifest has loaded', () => {
    expect(samplesSnapshot().consumers).toEqual([]);
  });
});
