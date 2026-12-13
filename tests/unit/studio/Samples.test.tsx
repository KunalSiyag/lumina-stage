import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../../src/studio/App';
import { registerShellAutomation } from '../../../src/studio/shell';
import { resetStudio, stubManifestFetch } from './helpers';

type Studio = Record<string, unknown>;
const studio = () => (window as unknown as { __studio: Studio }).__studio;

beforeEach(() => {
  resetStudio();
  registerShellAutomation();
  window.location.hash = '#/samples';
});

afterEach(() => {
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
