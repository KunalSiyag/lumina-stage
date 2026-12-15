import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { inProcessPipelineClient } from '../../../fixtures/pipeline-worker';

vi.mock('../../../../src/shared/pipeline/workers', () => ({
  createPipelineClient: () => inProcessPipelineClient(),
}));

import { App } from '../../../../src/studio/App';
import { registerShellAutomation } from '../../../../src/studio/shell';
import { useSprite } from '../../../../src/studio/sprite/spriteStore';
import { resetStudio } from '../helpers';
import { sha256, stubFetch } from './wizardHelpers';

type PreviewAutomation = {
  clip: string | null;
  clipId: string | null;
  frameIndex: number;
  frameCount: number;
  frameAssetId: string | null;
  frameHash: string | null;
  displayedFrameHash: string | null;
  fps: number;
  playing: boolean;
  loop: boolean;
  cell: { w: number; h: number } | null;
};

type Studio = {
  sprite: {
    step: string;
    clips: Array<{ id: string; name: string; fps: number; loop: boolean; frameCount: number; frameHashes: string[] }>;
    preview: PreviewAutomation;
  };
};

const studio = () => (window as unknown as { __studio: Studio }).__studio;
const preview = () => studio().sprite.preview;

/** Tracks putImageData calls per canvas so tests can verify exact RGBA bytes painted onto preview-canvas. */
function installCanvasRecorder() {
  const painted = new Map<HTMLCanvasElement, ImageData[]>();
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
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    return {
      putImageData: (img: ImageData) => {
        const list = painted.get(this) ?? [];
        list.push(img);
        painted.set(this, list);
      },
    } as unknown as CanvasRenderingContext2D;
  });
  return {
    lastPainted(canvas: HTMLCanvasElement): ImageData | undefined {
      const list = painted.get(canvas);
      return list?.[list.length - 1];
    },
    history(canvas: HTMLCanvasElement): ImageData[] {
      return painted.get(canvas) ?? [];
    },
  };
}

/** Deterministic rAF queue for stepping frame clock callbacks in jsdom. */
function installRafQueue() {
  let nextId = 1;
  const callbacks = new Map<number, FrameRequestCallback>();
  const requestSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
    const id = nextId++;
    callbacks.set(id, cb);
    return id;
  });
  const cancelSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
    callbacks.delete(id);
  });
  return {
    pending: () => callbacks.size,
    requestSpy,
    cancelSpy,
    flush(nowMs: number) {
      const entries = [...callbacks.entries()];
      callbacks.clear();
      act(() => {
        for (const [, cb] of entries) cb(nowMs);
      });
    },
  };
}

/** Replicates the exact library/user-testing.md slider recipe (setting el.value + dispatching native input). */
function driveRangeNative(testId: string, nextValue: string) {
  const el = screen.getByTestId(testId) as HTMLInputElement;
  act(() => {
    el.value = nextValue;
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

beforeEach(() => {
  resetStudio();
  registerShellAutomation();
  window.location.hash = '#/sprites';
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function openSampleInPreview() {
  render(<App />);
  await screen.findByTestId('page-sprites');
  await userEvent.click(screen.getByTestId('wizard-step-preview').querySelector('button')!);
  expect(await screen.findByTestId('step-preview')).toHaveAttribute('data-state', 'empty');
  await userEvent.click(screen.getByTestId('preview-load-sample'));
  await waitFor(() => expect(screen.getByTestId('step-preview')).toHaveAttribute('data-state', 'ready'), { timeout: 25_000 });
}

describe('Preview step', () => {
  it('shows an empty gate with one-click sample load when no clips are aligned yet', async () => {
    stubFetch();
    installCanvasRecorder();
    render(<App />);
    await screen.findByTestId('page-sprites');

    expect(screen.getByTestId('wizard-step-preview')).toHaveAttribute('data-state', 'available');
    await userEvent.click(within(screen.getByTestId('wizard-step-preview')).getByRole('button'));

    expect(await screen.findByTestId('step-preview')).toHaveAttribute('data-state', 'empty');
    expect(screen.getByTestId('preview-empty')).toBeInTheDocument();
    expect(screen.getByTestId('preview-load-sample')).toBeEnabled();
    expect(preview()).toMatchObject({ clip: null, frameIndex: 0, frameCount: 0, playing: false });
  });

  it('plays the 4-frame sample at 4 fps and 12 fps, loops, paints exact RGBA bytes, and keeps §13 in sync', async () => {
    stubFetch();
    const recorder = installCanvasRecorder();
    const raf = installRafQueue();

    await openSampleInPreview();

    const idleClip = useSprite.getState().clips.find((c) => c.name === 'idle')!;
    expect(idleClip.frames).toHaveLength(4);

    const canvas = screen.getByTestId('preview-canvas') as HTMLCanvasElement;
    expect(canvas.width).toBe(idleClip.frames[0]!.width);
    expect(canvas.height).toBe(idleClip.frames[0]!.height);
    expect(sha256(recorder.lastPainted(canvas)!)).toBe(idleClip.frameHashes[0]);
    expect(preview()).toMatchObject({
      clip: 'idle',
      frameIndex: 0,
      frameCount: 4,
      fps: 8,
      playing: false,
      loop: true,
      frameHash: idleClip.frameHashes[0],
      displayedFrameHash: idleClip.frameHashes[0],
    });

    // Change fps to 4 via preset and start playback
    await userEvent.click(screen.getByTestId('preview-fps-preset-4'));
    expect(preview().fps).toBe(4);
    expect(useSprite.getState().preview.fps).toBe(4);
    expect(useSprite.getState().clips.find((c) => c.id === idleClip.id)!.fps).toBe(4);

    await userEvent.click(screen.getByTestId('preview-play'));
    expect(preview().playing).toBe(true);
    expect(raf.pending()).toBe(1);

    // Step at 4 fps (250 ms/frame): anchor at 0, then advance 0 -> 1 -> 2 -> 3 -> 0
    const seenAt4: number[] = [preview().frameIndex];
    const dt = 1000 / 60;
    for (let tick = 0; tick <= 60; tick++) {
      raf.flush(tick * dt);
      const idx = preview().frameIndex;
      if (idx !== seenAt4[seenAt4.length - 1]) {
        seenAt4.push(idx);
        // Every frame change must synchronously paint the exact aligned cell RGBA bytes onto preview-canvas
        expect(sha256(recorder.lastPainted(canvas)!)).toBe(idleClip.frameHashes[idx]);
        expect(preview().displayedFrameHash).toBe(idleClip.frameHashes[idx]);
        expect(canvas.dataset.frameIndex).toBe(String(idx));
      }
    }
    expect(seenAt4).toEqual([0, 1, 2, 3, 0]);

    // Change to 12 fps using the native range slider recipe while playing
    driveRangeNative('preview-fps-slider', '12');
    expect(preview().fps).toBe(12);
    expect(useSprite.getState().preview.fps).toBe(12);

    // Anchor new fps and run 1000 ms (12 frames -> 3 full 4-frame loops)
    const startMs = 2000;
    const seenAt12: number[] = [preview().frameIndex];
    for (let tick = 0; tick <= 60; tick++) {
      raf.flush(startMs + tick * dt);
      const idx = preview().frameIndex;
      if (idx !== seenAt12[seenAt12.length - 1]) {
        seenAt12.push(idx);
        expect(sha256(recorder.lastPainted(canvas)!)).toBe(idleClip.frameHashes[idx]);
      }
    }
    expect(seenAt12).toEqual([0, 1, 2, 3, 0, 1, 2, 3, 0, 1, 2, 3, 0]);

    // Pause stops rAF
    await userEvent.click(screen.getByTestId('preview-play'));
    expect(preview().playing).toBe(false);
    expect(raf.pending()).toBe(0);
  }, 30_000);

  it('scrubs to frame 2 with exact source pixels, scrubs to frame 0, and resumes in order', async () => {
    stubFetch();
    const recorder = installCanvasRecorder();
    const raf = installRafQueue();

    await openSampleInPreview();
    const idleClip = useSprite.getState().clips.find((c) => c.name === 'idle')!;
    const canvas = screen.getByTestId('preview-canvas') as HTMLCanvasElement;

    // Start playing, then scrub to frame 2 via the native slider recipe (must pause & display exact frame 2)
    await userEvent.click(screen.getByTestId('preview-play'));
    expect(preview().playing).toBe(true);

    driveRangeNative('preview-scrub', '2');
    expect(preview()).toMatchObject({
      frameIndex: 2,
      playing: false,
      frameHash: idleClip.frameHashes[2],
      displayedFrameHash: idleClip.frameHashes[2],
    });
    expect(sha256(recorder.lastPainted(canvas)!)).toBe(idleClip.frameHashes[2]);
    expect(idleClip.frameHashes[2]).not.toBe(idleClip.frameHashes[0]);
    expect(raf.pending()).toBe(0);

    // Scrub to frame 0 via filmstrip thumbnail, then resume and verify 0 -> 1 -> 2 -> 3 -> 0
    await userEvent.click(screen.getByTestId('preview-thumb-0'));
    expect(preview().frameIndex).toBe(0);
    expect(sha256(recorder.lastPainted(canvas)!)).toBe(idleClip.frameHashes[0]);

    await userEvent.click(screen.getByTestId('preview-fps-preset-4'));
    await userEvent.click(screen.getByTestId('preview-play'));
    expect(preview().playing).toBe(true);

    const resumed: number[] = [preview().frameIndex];
    raf.flush(0);
    for (const t of [250, 500, 750, 1000]) {
      raf.flush(t);
      resumed.push(preview().frameIndex);
    }
    expect(resumed).toEqual([0, 1, 2, 3, 0]);
  }, 30_000);

  it('supports non-looping playback, clip switching, step buttons, and cleans up rAF on unmount', async () => {
    stubFetch();
    const recorder = installCanvasRecorder();
    const raf = installRafQueue();

    await openSampleInPreview();
    const clips = useSprite.getState().clips;
    const walkClip = clips.find((c) => c.name === 'walk')!;
    const jumpClip = clips.find((c) => c.name === 'jump')!;
    const canvas = screen.getByTestId('preview-canvas') as HTMLCanvasElement;

    // Switch to walk clip (4 frames, 12 fps)
    await userEvent.click(screen.getByTestId(`preview-clip-${walkClip.id}`));
    expect(preview()).toMatchObject({
      clip: 'walk',
      frameIndex: 0,
      frameCount: 4,
      fps: 12,
      loop: true,
      frameHash: walkClip.frameHashes[0],
    });
    expect(sha256(recorder.lastPainted(canvas)!)).toBe(walkClip.frameHashes[0]);

    // Step forward/back buttons
    await userEvent.click(screen.getByTestId('preview-next'));
    expect(preview().frameIndex).toBe(1);
    await userEvent.click(screen.getByTestId('preview-prev'));
    expect(preview().frameIndex).toBe(0);
    await userEvent.click(screen.getByTestId('preview-prev'));
    expect(preview().frameIndex).toBe(3); // wraps because loop is true

    // Disable loop, scrub to 0, play to end: must stop on frame 3
    await userEvent.click(screen.getByTestId('preview-loop'));
    expect(preview().loop).toBe(false);
    expect(useSprite.getState().preview.loop).toBe(false);

    await userEvent.click(screen.getByTestId('preview-thumb-0'));
    await userEvent.click(screen.getByTestId('preview-fps-preset-4'));
    await userEvent.click(screen.getByTestId('preview-play'));
    raf.flush(0);
    raf.flush(250);
    expect(preview()).toMatchObject({ frameIndex: 1, playing: true });
    raf.flush(500);
    expect(preview()).toMatchObject({ frameIndex: 2, playing: true });
    raf.flush(750);
    expect(preview()).toMatchObject({ frameIndex: 3, playing: true });
    raf.flush(1000);
    expect(preview()).toMatchObject({ frameIndex: 3, playing: false });
    expect(raf.pending()).toBe(0);

    // Pressing Play from the final frame of a non-looping clip restarts from frame 0
    await userEvent.click(screen.getByTestId('preview-play'));
    expect(preview()).toMatchObject({ frameIndex: 0, playing: true });

    // Navigating away from Preview cancels rAF and stops playback
    await userEvent.click(within(screen.getByTestId('wizard-step-slice')).getByRole('button'));
    expect(preview().playing).toBe(false);
    expect(raf.pending()).toBe(0);

    // Returning to Preview and selecting 1-frame jump clip works cleanly
    await userEvent.click(screen.getByTestId('align-to-preview'));
    await userEvent.click(screen.getByTestId(`preview-clip-${jumpClip.id}`));
    expect(preview()).toMatchObject({ clip: 'jump', frameIndex: 0, frameCount: 1, frameHash: jumpClip.frameHashes[0] });
  }, 30_000);

  it('supports numeric fps typing, keyboard shortcuts, viewport toggles, and Start over reset', async () => {
    stubFetch();
    installCanvasRecorder();
    const raf = installRafQueue();

    await openSampleInPreview();

    // Typing a new fps into the numeric input updates clip + preview fps
    const fpsInput = screen.getByTestId('preview-fps') as HTMLInputElement;
    await userEvent.clear(fpsInput);
    await userEvent.type(fpsInput, '24');
    expect(preview().fps).toBe(24);
    expect(screen.getByTestId('preview-fps-label')).toHaveTextContent('24 fps');

    // Keyboard shortcuts when focus is outside inputs
    (document.activeElement as HTMLElement | null)?.blur();
    await userEvent.keyboard('{ArrowRight}');
    expect(preview().frameIndex).toBe(1);
    await userEvent.keyboard('{ArrowLeft}');
    expect(preview().frameIndex).toBe(0);
    await userEvent.keyboard(' ');
    expect(preview().playing).toBe(true);
    await userEvent.keyboard(' ');
    expect(preview().playing).toBe(false);

    // Viewport controls (backdrop, zoom, guides)
    await userEvent.click(screen.getByTestId('preview-bg-dark'));
    expect(screen.getByTestId('preview-stage')).toHaveAttribute('data-background', 'dark');
    await userEvent.click(screen.getByTestId('preview-zoom-2x'));
    expect(screen.getByTestId('preview-stage')).toHaveAttribute('data-zoom', '2x');
    expect(screen.queryByTestId('preview-guides')).not.toBeInTheDocument();
    await userEvent.click(screen.getByTestId('preview-show-guides'));
    expect(screen.getByTestId('preview-guides')).toBeInTheDocument();

    // Start over resets preview state and stops playback
    await userEvent.click(screen.getByTestId('preview-play'));
    expect(preview().playing).toBe(true);
    await userEvent.click(screen.getByTestId('sprite-reset'));
    expect(preview()).toMatchObject({ clip: null, frameIndex: 0, frameCount: 0, playing: false });
    expect(raf.pending()).toBe(0);
  }, 30_000);

  it('keeps the scrubbed frame painted when reselecting the paused active clip at a nonzero index', async () => {
    stubFetch();
    const recorder = installCanvasRecorder();
    installRafQueue();

    await openSampleInPreview();
    const idleClip = studio().sprite.clips.find((c) => c.name === 'idle')!;
    const walkClip = studio().sprite.clips.find((c) => c.name === 'walk')!;
    const canvas = screen.getByTestId('preview-canvas') as HTMLCanvasElement;

    // Scrub paused idle clip to nonzero index 2
    driveRangeNative('preview-scrub', '2');
    expect(preview()).toMatchObject({
      clip: 'idle',
      frameIndex: 2,
      playing: false,
      frameHash: idleClip.frameHashes[2],
      displayedFrameHash: idleClip.frameHashes[2],
    });
    expect(canvas.dataset.frameIndex).toBe('2');
    expect(canvas.dataset.frameHash).toBe(idleClip.frameHashes[2]);
    expect(sha256(recorder.lastPainted(canvas)!)).toBe(idleClip.frameHashes[2]);
    expect(screen.getByTestId('preview-frame-readout')).toHaveTextContent('Frame 3 / 4 (index 2)');

    // Reselect the already-active idle clip button while paused at index 2
    await userEvent.click(screen.getByTestId(`preview-clip-${idleClip.id}`));

    expect(preview()).toMatchObject({
      clip: 'idle',
      frameIndex: 2,
      playing: false,
      frameHash: idleClip.frameHashes[2],
      displayedFrameHash: idleClip.frameHashes[2],
    });
    expect(canvas.dataset.frameIndex).toBe('2');
    expect(canvas.dataset.frameHash).toBe(idleClip.frameHashes[2]);
    expect(sha256(recorder.lastPainted(canvas)!)).toBe(idleClip.frameHashes[2]);
    expect(screen.getByTestId('preview-frame-readout')).toHaveTextContent('Frame 3 / 4 (index 2)');

    // Switching to a different clip still resets to frame 0 and paints walk frame 0
    await userEvent.click(screen.getByTestId(`preview-clip-${walkClip.id}`));
    expect(preview()).toMatchObject({
      clip: 'walk',
      frameIndex: 0,
      playing: false,
      frameHash: walkClip.frameHashes[0],
      displayedFrameHash: walkClip.frameHashes[0],
    });
    expect(canvas.dataset.frameIndex).toBe('0');
    expect(sha256(recorder.lastPainted(canvas)!)).toBe(walkClip.frameHashes[0]);

    // Scrub walk to index 3 and reselect walk -> stays on frame 3
    driveRangeNative('preview-scrub', '3');
    await userEvent.click(screen.getByTestId(`preview-clip-${walkClip.id}`));
    expect(preview()).toMatchObject({
      clip: 'walk',
      frameIndex: 3,
      playing: false,
      frameHash: walkClip.frameHashes[3],
      displayedFrameHash: walkClip.frameHashes[3],
    });
    expect(canvas.dataset.frameIndex).toBe('3');
    expect(sha256(recorder.lastPainted(canvas)!)).toBe(walkClip.frameHashes[3]);
  }, 30_000);
});
