import 'fake-indexeddb/auto';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../../src/studio/App';
import { listProjects } from '../../../src/shared/store';
import { registerShellAutomation } from '../../../src/studio/shell';
import { stubDemoFetch } from '../../fixtures/pipeline-worker';
import { resetStudio, stubManifestFetch } from './helpers';

vi.mock('../../../src/shared/pipeline/workers', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../../src/shared/pipeline/workers')>();
  const { inProcessPipelineClient: client } = await import('../../fixtures/pipeline-worker');
  return { ...original, createPipelineClient: () => client() };
});

type Studio = Record<string, unknown>;
const studio = () => (window as unknown as { __studio: Studio }).__studio;

beforeEach(() => {
  resetStudio();
  registerShellAutomation();
  window.location.hash = '#/samples';
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('sample library page', () => {
  it('loads the manifest from a document-relative URL and previews a sample locally', async () => {
    const fetchMock = stubManifestFetch();
    render(<App />);
    await screen.findByTestId('sample-grid');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('demo/manifest.json');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Sample Library');

    const preview = screen.getByTestId('sample-preview');
    expect(preview).toHaveAttribute('data-sample-id', 'fox-anchor');
    expect(screen.getByTestId('sample-preview-image')).toHaveAttribute('src', 'demo/fox-anchor.png');
    expect(screen.getByTestId('sample-provenance')).toHaveTextContent('orchestrator-generated original art');

    await userEvent.click(screen.getByTestId('sample-fox-strip-walk'));
    expect(screen.getByTestId('sample-preview')).toHaveAttribute('data-sample-id', 'fox-strip-walk');
    expect(screen.getByTestId('sample-preview-url')).toHaveTextContent('demo/fox-strip-walk.png');
    expect(screen.getByTestId('sample-preview-name')).toHaveTextContent('Fox Mechanic - Walk strip (4f)');
  });

  it('filters by the tool that consumes the sample and links each consumer to its route', async () => {
    stubManifestFetch();
    render(<App />);
    await screen.findByTestId('sample-grid');

    await userEvent.click(screen.getByTestId('sample-filter-tiles'));
    const grid = screen.getByTestId('sample-grid');
    expect(within(grid).getAllByRole('button')).toHaveLength(1);
    expect(screen.getByTestId('sample-tile-cobble')).toBeInTheDocument();

    await userEvent.click(screen.getByTestId('sample-filter-all'));
    expect(within(screen.getByTestId('sample-grid')).getAllByRole('button')).toHaveLength(10);

    await userEvent.click(screen.getByTestId('sample-fox-anchor'));
    expect(screen.getByTestId('sample-consumer-relight')).toHaveAttribute('href', '#/relight');
  });

  it('reports the manifest, selection and per-image load results to the automation surface', async () => {
    stubManifestFetch();
    render(<App />);
    await screen.findByTestId('sample-grid');
    await act(async () => {
      for (const image of screen.getAllByRole('img')) {
        Object.defineProperty(image, 'naturalWidth', { value: 10, configurable: true });
        image.dispatchEvent(new Event('load'));
      }
    });
    await waitFor(() => {
      const samples = studio().samples as { count: number; status: string; assets: { image: string; url: string }[] };
      expect(samples.status).toBe('ready');
      expect(samples.count).toBe(10);
      expect(samples.assets.every((asset) => asset.image === 'loaded' && !asset.url.startsWith('/'))).toBe(true);
    });
    expect(studio().samples).toMatchObject({
      selectedId: 'fox-anchor',
      provenance: { origin: 'orchestrator-generated original art', thirdPartyIP: false },
    });
  });

  it('shows an honest error and a retry when the manifest cannot be loaded', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('nope', { status: 404 }))
      .mockResolvedValue(new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    render(<App />);
    const alert = await screen.findByTestId('samples-error');
    expect(alert).toHaveTextContent('HTTP 404');
    expect(studio().samples).toMatchObject({ status: 'error' });
    await userEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  });
});

describe('sample library: one sample per tool', () => {
  it('opens a usable sample for each of the seven tools and lists them for the automation surface', async () => {
    stubManifestFetch();
    render(<App />);
    await screen.findByTestId('sample-grid');
    const tools = ['sprites', 'relight', 'arena', 'tiles', 'parallax', 'turnaround', 'photo'];
    for (const slug of tools) {
      await userEvent.click(screen.getByTestId(`sample-filter-${slug}`));
      const cards = within(screen.getByTestId('sample-grid')).getAllByRole('button');
      expect(cards.length, slug).toBeGreaterThan(0);
      await userEvent.click(cards[0]!);
      expect(screen.getByTestId(`sample-consumer-${slug}`)).toHaveAttribute('href', `#/${slug}`);
    }
    expect(screen.queryByTestId('sample-project')).toBeNull();
    await userEvent.click(screen.getByTestId('sample-filter-arena'));
    expect(screen.getByTestId('sample-project')).toBeInTheDocument();
    const samples = studio().samples as { consumers: { slug: string; assetIds: string[]; path: string | null }[] };
    expect(samples.consumers.map((entry) => entry.slug)).toEqual(expect.arrayContaining(tools));
    for (const slug of tools) expect(samples.consumers.find((entry) => entry.slug === slug)?.assetIds.length).toBeGreaterThan(0);
  });
});

describe('sample sprite project panel', () => {
  function stubCanvas() {
    const putImageData = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ putImageData } as unknown as CanvasRenderingContext2D);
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
    return putImageData;
  }

  it('builds idle, walk and jump on request, draws every aligned frame and saves nothing', async () => {
    const { urls } = stubDemoFetch();
    const putImageData = stubCanvas();
    render(<App />);
    await screen.findByTestId('sample-grid');

    const panel = screen.getByTestId('sample-project');
    expect(panel).toHaveAttribute('data-status', 'idle');
    expect(urls).toEqual(['demo/manifest.json']);
    expect(studio().samples).toMatchObject({ spriteProject: { status: 'idle', clipCount: 0, storage: 'memory' } });

    await userEvent.click(screen.getByTestId('sample-project-build'));
    expect(await screen.findByTestId('sample-project-building')).toHaveTextContent('Slicing and aligning');
    await screen.findByTestId('sample-project-clips', undefined, { timeout: 20_000 });

    expect(panel).toHaveAttribute('data-status', 'ready');
    const clips = ['idle', 'walk', 'jump'].map((name) => screen.getByTestId(`sample-project-clip-${name}`));
    expect(clips.map((clip) => [clip.getAttribute('data-frame-count'), clip.getAttribute('data-fps')])).toEqual([
      ['4', '8'],
      ['4', '12'],
      ['1', '12'],
    ]);
    expect(within(clips[0]!).getAllByRole('img')).toHaveLength(4);
    expect(within(clips[2]!).getAllByRole('img')).toHaveLength(1);
    expect(screen.getByTestId('sample-project-cell').textContent).toMatch(/^\d+ × \d+, pivot bottom-centre$/);
    expect(screen.getByTestId('sample-project-consumer-arena')).toHaveAttribute('href', '#/arena');

    await waitFor(() => expect(putImageData).toHaveBeenCalledTimes(9));
    const spriteProject = (studio().samples as { spriteProject: { cell: { w: number; h: number }; clipCount: number; frameCount: number } }).spriteProject;
    expect(spriteProject).toMatchObject({ clipCount: 3, frameCount: 9 });
    const drawn = putImageData.mock.calls[0]![0] as { width: number; height: number };
    expect([drawn.width, drawn.height]).toEqual([spriteProject.cell.w, spriteProject.cell.h]);

    expect(urls.every((url) => url.startsWith('demo/'))).toBe(true);
    expect(await indexedDB.databases()).toEqual([]);
    expect(await listProjects()).toEqual([]);
  }, 30_000);

  it('shows an honest error with a retry when a sample strip cannot be read', async () => {
    const { fetchMock } = stubDemoFetch();
    const real = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation((input: string | URL | Request) =>
      String(input).endsWith('fox-strip-walk.png') ? Promise.resolve(new Response('gone', { status: 404 })) : real(input),
    );
    stubCanvas();
    render(<App />);
    await screen.findByTestId('sample-grid');
    await userEvent.click(screen.getByTestId('sample-project-build'));
    const alert = await screen.findByTestId('sample-project-error');
    expect(alert).toHaveTextContent('demo/fox-strip-walk.png answered HTTP 404');
    expect(studio().samples).toMatchObject({ spriteProject: { status: 'error', clipCount: 0 } });

    fetchMock.mockImplementation(real);
    await userEvent.click(within(alert).getByTestId('sample-project-retry'));
    await screen.findByTestId('sample-project-clips', undefined, { timeout: 20_000 });
    expect(screen.queryByTestId('sample-project-error')).toBeNull();
  }, 30_000);
});
