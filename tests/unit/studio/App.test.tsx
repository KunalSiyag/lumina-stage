import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/shared/pipeline/workers', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../../src/shared/pipeline/workers')>();
  const { inProcessPipelineClient: client } = await import('../../fixtures/pipeline-worker');
  return { ...original, createPipelineClient: () => client() };
});

import { App } from '../../../src/studio/App';
import { registerShellAutomation } from '../../../src/studio/shell';
import { TOOLS } from '../../../src/studio/tools';
import { resetStudio, stubManifestFetch } from './helpers';
import { stubPhotoFetch } from './photo/helpers';

type Studio = Record<string, unknown>;
const studio = () => (window as unknown as { __studio: Studio }).__studio;

async function goto(hash: string) {
  await act(async () => {
    window.location.hash = hash;
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
}

beforeEach(() => {
  resetStudio();
  stubManifestFetch();
  registerShellAutomation();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('hub shell', () => {
  it('renders the brand, the primary navigation and keyless sample entry points at the root', () => {
    render(<App />);
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Sprite Studio');
    expect(screen.getByTestId('brand')).toHaveTextContent('Sprite Studio');
    const nav = screen.getByTestId('primary-nav');
    for (const tool of TOOLS) {
      expect(within(nav).getByRole('link', { name: tool.heading })).toHaveAttribute('href', `#${tool.path}`);
    }
    expect(screen.getByTestId('home-sample-entry')).toHaveAttribute('href', '#/samples');
    expect(screen.getByTestId('nav-home')).toHaveAttribute('aria-current', 'page');
  });

  it('links to the Cinema Stage with a document-relative URL', () => {
    render(<App />);
    expect(screen.getByTestId('link-cinema-stage')).toHaveAttribute('href', 'stage.html');
    expect(screen.getByTestId('home-link-cinema-stage')).toHaveAttribute('href', 'stage.html');
  });

  it('never uses a root-absolute URL, so the build works below a subpath', () => {
    const { container } = render(<App />);
    const urls = [...container.querySelectorAll('[href], [src]')].map(
      (element) => element.getAttribute('href') ?? element.getAttribute('src') ?? '',
    );
    expect(urls.length).toBeGreaterThan(10);
    expect(urls.filter((url) => url.startsWith('/'))).toEqual([]);
  });

  it('becomes ready after the first routed render and reports the route', async () => {
    render(<App />);
    await waitFor(() => expect(studio().ready).toBe(true));
    expect(studio().route).toEqual({ path: '/', name: 'home', params: {} });
  });

  it.each(TOOLS.filter((tool) => !tool.ready))(
    '$heading shows its heading, a later-milestone note and a way back to the hub',
    async (tool) => {
      render(<App />);
      await goto(`#${tool.path}`);
      expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(tool.heading);
      expect(screen.getByTestId('tool-placeholder')).toHaveTextContent(/arrives in a later milestone/i);
      expect(screen.getByTestId('nav-' + tool.slug)).toHaveAttribute('aria-current', 'page');
      expect(screen.getByTestId('link-hub')).toHaveAttribute('href', '#/');
      expect(studio().route).toMatchObject({ name: tool.slug, path: tool.path });
      expect(document.title).toBe(`${tool.heading} · Sprite Studio`);

      await userEvent.click(screen.getByTestId('tool-back-hub'));
      await goto('#/');
      expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Sprite Studio');
    },
  );

  it('opens the generator wizard on its route, with a notice for a project id that is not open', async () => {
    render(<App />);
    await goto('#/sprites/proj-42');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Sprite Generator');
    expect(screen.getByTestId('page-sprites')).toBeInTheDocument();
    expect(screen.queryByTestId('tool-placeholder')).not.toBeInTheDocument();
    expect(screen.getByTestId('sprite-route-notice')).toHaveTextContent('proj-42');
    expect(screen.getByTestId('tool-project-id')).toHaveTextContent('proj-42');
    expect(screen.getByTestId('link-hub')).toHaveAttribute('href', '#/');
    expect(studio().route).toEqual({ path: '/sprites/proj-42', name: 'sprites', params: { projectId: 'proj-42' } });

    const openId = (studio().project as { id: string }).id;
    await goto(`#/sprites/${openId}`);
    expect(screen.queryByTestId('sprite-route-notice')).not.toBeInTheDocument();
  });

  it('opens the Project Library on its route with a link back to the hub', async () => {
    render(<App />);
    await goto('#/library');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Project Library');
    expect(screen.getByTestId('page-library')).toBeInTheDocument();
    expect(screen.queryByTestId('tool-placeholder')).not.toBeInTheDocument();
    expect(screen.getByTestId('link-hub')).toHaveAttribute('href', '#/');
    expect(studio().route).toEqual({ path: '/library', name: 'library', params: {} });
  });

  it('opens the Turnaround viewer on its route instead of a placeholder', async () => {
    render(<App />);
    await goto('#/turnaround');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Turnaround');
    expect(screen.getByTestId('page-turnaround')).toBeInTheDocument();
    expect(screen.queryByTestId('tool-placeholder')).not.toBeInTheDocument();
    expect(screen.getByTestId('link-hub')).toHaveAttribute('href', '#/');
    expect(screen.getByTestId('turnaround-viewer-order')).toHaveTextContent('N · NE · E · SE · S · SW · W · NW');
  });

  it('opens the Tileset Forge on its route instead of a placeholder', async () => {
    render(<App />);
    await goto('#/tiles');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Tileset Forge');
    expect(screen.getByTestId('page-tiles')).toBeInTheDocument();
    expect(screen.queryByTestId('tool-placeholder')).not.toBeInTheDocument();
    expect(screen.getByTestId('link-hub')).toHaveAttribute('href', '#/');
    expect(screen.getByTestId('tiles-layout-corner')).toHaveAttribute('aria-pressed', 'true');
  });

  it('opens the Parallax Diorama on its route instead of a placeholder', async () => {
    render(<App />);
    await goto('#/parallax');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Parallax Diorama');
    expect(screen.getByTestId('page-parallax')).toBeInTheDocument();
    expect(screen.queryByTestId('tool-placeholder')).not.toBeInTheDocument();
    expect(screen.getByTestId('link-hub')).toHaveAttribute('href', '#/');
    expect(screen.getByTestId('nav-parallax')).toHaveAttribute('aria-current', 'page');
    expect(studio().route).toEqual({ path: '/parallax', name: 'parallax', params: {} });
  });

  it('opens the Photo to Sprite tool on its route and cuts the sample out locally', async () => {
    stubPhotoFetch();
    render(<App />);
    await goto('#/photo');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Photo to Sprite');
    expect(screen.getByTestId('page-photo')).toBeInTheDocument();
    expect(screen.queryByTestId('tool-placeholder')).not.toBeInTheDocument();
    expect(screen.getByTestId('link-hub')).toHaveAttribute('href', '#/');
    expect(studio().route).toEqual({ path: '/photo', name: 'photo', params: {} });
    expect(screen.getByTestId('nav-photo')).toHaveAttribute('aria-current', 'page');

    // The keyless sample path works through the whole app: the photo is cut out and both cycles build.
    await waitFor(() => expect(screen.getByTestId('photo-status')).toHaveAttribute('data-status', 'ready'), { timeout: 120_000 });
    const photo = studio().photo as { source: { kind: string }; cycles: { idle: { frameCount: number }; walk: { frameCount: number } } };
    expect(photo.source.kind).toBe('sample');
    expect(photo.cycles.idle.frameCount).toBe(6);
    expect(photo.cycles.walk.frameCount).toBe(8);
  }, 150_000);

  it('shows a not-found page with a link home instead of a blank view', async () => {
    render(<App />);
    await goto('#/nowhere');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Page not found');
    expect(screen.getByTestId('not-found-home')).toHaveAttribute('href', '#/');
  });

  it('follows browser Back and Forward through hash changes', async () => {
    render(<App />);
    await goto('#/arena');
    await goto('#/tiles');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Tileset Forge');
    await act(async () => {
      window.history.back();
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Playtest Arena');
  });

  it('reports the rendered route, never a hash whose page has not committed', async () => {
    render(<App />);
    await waitFor(() => expect(studio().ready).toBe(true));
    expect(studio().route).toEqual({ path: '/', name: 'home', params: {} });

    // A hash change lands before React commits the new page; the automation surface must keep
    // reporting the route that is actually on screen so a wait on `route` can never observe a
    // destination before its heading exists.
    window.location.hash = '#/relight';
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Sprite Studio');
    expect(studio().route).toEqual({ path: '/', name: 'home', params: {} });

    await goto('#/relight');
    expect(screen.getByTestId('page-relight')).toBeInTheDocument();
    expect(studio().route).toEqual({ path: '/relight', name: 'relight', params: {} });
  });

  it('opens the key panel from every page', async () => {
    render(<App />);
    for (const hash of ['#/', '#/samples', '#/photo']) {
      await goto(hash);
      await userEvent.click(screen.getByTestId('key-button'));
      expect(screen.getByRole('dialog', { name: 'Gemini API key' })).toBeInTheDocument();
      await userEvent.keyboard('{Escape}');
      expect(screen.queryByTestId('key-panel')).not.toBeInTheDocument();
    }
  });
});
