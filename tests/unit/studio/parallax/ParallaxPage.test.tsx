import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../../src/shared/pipeline/workers', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../../../src/shared/pipeline/workers')>();
  const { inProcessPipelineClient: client } = await import('../../../fixtures/pipeline-worker');
  return { ...original, createPipelineClient: () => client() };
});

import { resetAutomation } from '../../../../src/studio/automation';
import { ParallaxPage } from '../../../../src/studio/pages/Parallax';
import { parallaxSnapshot } from '../../../../src/studio/parallax/parallaxAutomation';
import { resetParallax } from '../../../../src/studio/parallax/parallaxStore';
import { stubParallaxFetch } from './helpers';

type Snapshot = ReturnType<typeof parallaxSnapshot>;
const studioParallax = (): Snapshot => parallaxSnapshot();

async function renderReady() {
  render(<ParallaxPage />);
  await waitFor(() => expect(screen.getByTestId('parallax-status')).toHaveAttribute('data-status', 'ready'), { timeout: 45_000 });
}

async function sceneReady(id: string) {
  await waitFor(() => expect(studioParallax().scene?.id).toBe(id), { timeout: 45_000 });
  await waitFor(() => expect(studioParallax().status).toBe('ready'), { timeout: 45_000 });
}

beforeEach(() => {
  resetAutomation();
  resetParallax();
  stubParallaxFetch();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  resetParallax();
});

describe('ParallaxPage', () => {
  it('splits the bundled meadow keyless and lists the ordered layers', async () => {
    await renderReady();

    expect(screen.getByTestId('page-parallax')).toBeInTheDocument();
    expect(screen.getByTestId('parallax-scene-scene-meadow')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('parallax-scene-alpine-chalet')).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByTestId('parallax-layer-count')).toHaveTextContent('4');
    expect(screen.getAllByTestId(/^parallax-layer-\d+$/)).toHaveLength(4);

    const first = screen.getByTestId('parallax-layer-0');
    expect(first).toHaveAttribute('data-near', '0');
    expect(first).toHaveTextContent(/NEAR/);
    expect(screen.getByTestId('parallax-layer-3')).toHaveTextContent(/FAR/);

    const snap = studioParallax();
    expect(snap.status).toBe('ready');
    expect(snap.scene).toMatchObject({ id: 'scene-meadow', sourceWidth: 1672, sourceHeight: 941, bands: 4, feather: 4 });
    expect(snap.layers).toHaveLength(4);
    expect(snap.pointer).toEqual({ x: 0, y: 0, inside: false });
    // The §13 contract fields are all present and JSON-serializable.
    for (const field of ['scene', 'layers', 'renderer', 'pointer'] as const) {
      expect(snap).toHaveProperty(field);
    }
    expect(JSON.parse(JSON.stringify(snap))).toEqual(snap);
  }, 60_000);

  it('switches to a stage scene and replaces the meadow layers', async () => {
    await renderReady();
    const user = userEvent.setup();

    await user.click(screen.getByTestId('parallax-scene-alpine-chalet'));
    await sceneReady('alpine-chalet');

    const snap = studioParallax();
    expect(snap.scene).toMatchObject({ id: 'alpine-chalet', source: 'stage', sourceWidth: 1280, sourceHeight: 720, depthMode: 'rgb24', zMin: 1.8, zMax: 11.5 });
    expect(snap.layers).toHaveLength(4);
    expect(screen.getAllByTestId(/^parallax-layer-\d+$/)).toHaveLength(4);
    expect(screen.getByTestId('parallax-scene-alpine-chalet')).toHaveAttribute('aria-pressed', 'true');
  }, 90_000);

  it('re-splits when the band count changes through the segmented control', async () => {
    await renderReady();
    const user = userEvent.setup();

    await user.click(screen.getByTestId('parallax-bands-6'));
    await waitFor(() => expect(screen.getAllByTestId(/^parallax-layer-\d+$/)).toHaveLength(6), { timeout: 45_000 });
    expect(studioParallax().split.bands).toBe(6);
    expect(screen.getByTestId('parallax-layer-count')).toHaveTextContent('6');
  }, 90_000);

  it('sizes the viewer box to the loaded source aspect ratio', async () => {
    await renderReady();

    // The stage box carries the source's aspect inline; the canvas fills that box (parallax.css),
    // so the drawing buffer adopts the source ratio instead of the canvas's intrinsic 2:1.
    const stage = screen.getByTestId('parallax-stage');
    expect(stage.style.aspectRatio).toBe('1672 / 941');

    const user = userEvent.setup();
    await user.click(screen.getByTestId('parallax-scene-alpine-chalet'));
    await sceneReady('alpine-chalet');
    expect(screen.getByTestId('parallax-stage').style.aspectRatio).toBe('1280 / 720');
  }, 90_000);

  it('toggles layer visibility from the layer list', async () => {
    await renderReady();
    const user = userEvent.setup();

    await user.click(screen.getByTestId('parallax-layer-1-visible'));
    expect(screen.getByTestId('parallax-layer-1-visible')).toHaveAttribute('aria-pressed', 'false');
    expect(studioParallax().layers.map((layer) => layer.visible)).toEqual([true, false, true, true]);
  }, 60_000);

  it('moves the pointer over the stage and reports differential neutral-restoring transforms', async () => {
    await renderReady();

    const stage = screen.getByTestId('parallax-stage');
    const rect = { x: 0, y: 0, left: 0, top: 0, right: 1000, bottom: 500, width: 1000, height: 500, toJSON: () => ({}) };
    vi.spyOn(stage, 'getBoundingClientRect').mockReturnValue(rect as DOMRect);

    const move = (clientX: number, clientY: number) => {
      act(() => {
        fireEvent(stage, new MouseEvent('pointermove', { bubbles: true, clientX, clientY }));
      });
    };

    move(800, 375);
    let snap = studioParallax();
    expect(snap.pointer.x).toBeCloseTo(0.6, 10);
    expect(snap.pointer.y).toBe(0.5);
    expect(snap.pointer.inside).toBe(true);
    const near = snap.layers[0]!;
    const far = snap.layers[snap.layers.length - 1]!;
    expect(Math.abs(near.transform.x)).toBeGreaterThan(Math.abs(far.transform.x));
    expect(Math.abs(near.transform.y)).toBeGreaterThan(Math.abs(far.transform.y));

    move(500, 250);
    snap = studioParallax();
    expect(snap.pointer).toEqual({ x: 0, y: 0, inside: true });
    for (const layer of snap.layers) expect(layer.transform).toEqual({ x: 0, y: 0 });

    act(() => {
      fireEvent.pointerLeave(stage);
    });
    snap = studioParallax();
    expect(snap.pointer).toEqual({ x: 0, y: 0, inside: false });
    for (const layer of snap.layers) expect(layer.transform).toEqual({ x: 0, y: 0 });
  }, 60_000);

  it('explains honestly when WebGL2 is unavailable instead of failing the page', async () => {
    await renderReady();

    expect(screen.getByTestId('parallax-webgl-missing')).toBeInTheDocument();
    expect(screen.getByTestId('parallax-renderer')).toHaveAttribute('data-available', 'false');
    expect(studioParallax().renderer.available).toBe(false);
    // The local split still worked without the viewer.
    expect(studioParallax().scene!.nonemptyLayers).toBeGreaterThanOrEqual(3);
  }, 60_000);
});
