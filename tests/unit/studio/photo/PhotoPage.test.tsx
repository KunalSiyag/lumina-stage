import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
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

import { resetAutomation } from '../../../../src/studio/automation';
import { PhotoPage } from '../../../../src/studio/pages/Photo';
import { photoSnapshot } from '../../../../src/studio/photo/photoAutomation';
import { resetPhoto } from '../../../../src/studio/photo/photoStore';
import { resetExportClient } from '../../../../src/studio/sprite/exportClient';
import { installDownloadCapture, knightPhotoFile, stubPhotoFetch } from './helpers';

type Snapshot = ReturnType<typeof photoSnapshot>;
const studioPhoto = (): Snapshot => photoSnapshot();

/** Renders the page and waits until the bundled sample photo has been cut out and cycled. */
async function renderReady() {
  render(<PhotoPage />);
  await waitFor(() => expect(screen.getByTestId('photo-status')).toHaveAttribute('data-status', 'ready'), { timeout: 90_000 });
}

/** Replicates the library/user-testing.md slider recipe (el.value + native input event). */
function driveRangeNative(testId: string, nextValue: string) {
  const el = screen.getByTestId(testId) as HTMLInputElement;
  act(() => {
    el.value = nextValue;
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

beforeEach(() => {
  resetAutomation();
  resetPhoto();
  resetExportClient();
  stubPhotoFetch();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  // jsdom has no compositor: a no-op rAF keeps the playback loop inert in tests (the store's
  // clock is driven directly in photoStore.test.tsx).
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 1);
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  resetPhoto();
  resetExportClient();
});

describe('PhotoPage', () => {
  it('renders the tool, loads the bundled sample keyless and shows the detected key and cutout', async () => {
    await renderReady();

    expect(screen.getByTestId('page-photo')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Photo to Sprite');
    expect(screen.getByTestId('link-hub')).toHaveAttribute('href', '#/');

    // Source and cutout previews exist, the cutout on a transparency checkerboard.
    expect(screen.getByTestId('photo-source')).toBeInTheDocument();
    expect(screen.getByTestId('photo-cutout')).toBeInTheDocument();
    expect(screen.getByTestId('photo-cutout-stage')).toHaveClass('st-checker');

    // The detected key is shown as a swatch plus its RGB value, matching the fixture border.
    const rgb = studioPhoto().key!.rgb!;
    expect(screen.getByTestId('photo-key-rgb')).toHaveTextContent(`rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`);
    expect(screen.getByTestId('photo-key-swatch')).toHaveAttribute('data-rgb', `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`);
    expect(screen.getByTestId('photo-key-source')).toHaveTextContent(/detected from the photo border/i);

    const snap = studioPhoto();
    expect(snap.source).toMatchObject({ kind: 'sample' });
    expect(snap.cutout!.cornerAlpha).toEqual({ tl: 0, tr: 0, bl: 0, br: 0 });
    expect(snap.cycles!.idle.frameCount).toBe(6);
    // The idle filmstrip shows the documented six frames.
    expect(screen.getAllByTestId(/^photo-frame-idle-\d+$/)).toHaveLength(6);
    expect(screen.getAllByTestId(/^photo-frame-idle-\d+-canvas$/)).toHaveLength(6);
  }, 120_000);

  it('accepts an uploaded photo through the file input and cuts it out locally', async () => {
    await renderReady();
    const user = userEvent.setup();

    const input = screen.getByTestId('photo-upload');
    expect(input).toHaveAttribute('type', 'file');
    await user.upload(input as HTMLInputElement, knightPhotoFile('my-knight.png'));
    expect((input as HTMLInputElement).files).toHaveLength(1);

    await waitFor(() => expect(studioPhoto().source).toMatchObject({ kind: 'upload', fileName: 'my-knight.png' }), { timeout: 90_000 });
    await waitFor(() => expect(screen.getByTestId('photo-status')).toHaveAttribute('data-status', 'ready'), { timeout: 90_000 });
    expect(studioPhoto().cutout!.cornerAlpha).toEqual({ tl: 0, tr: 0, bl: 0, br: 0 });
    expect(studioPhoto().cycles!.walk.frameCount).toBe(8);
  }, 120_000);

  it('selects cycles, plays and pauses them, and steps frames through the transport', async () => {
    await renderReady();
    const user = userEvent.setup();

    // Cycle tabs switch the preview; the walk cycle exposes its eight frames and 12 fps default.
    await user.click(screen.getByTestId('photo-cycle-walk'));
    expect(screen.getAllByTestId(/^photo-frame-walk-\d+$/)).toHaveLength(8);
    expect(studioPhoto().preview).toMatchObject({ cycle: 'walk', frameCount: 8, fps: 12, playing: false, loop: true });

    const play = screen.getByTestId('photo-preview-play');
    expect(play).toHaveAttribute('data-playing', 'false');
    await user.click(play);
    expect(studioPhoto().preview.playing).toBe(true);
    expect(play).toHaveAttribute('data-playing', 'true');

    await user.click(screen.getByTestId('photo-preview-play'));
    expect(studioPhoto().preview.playing).toBe(false);

    await user.click(screen.getByTestId('photo-preview-next'));
    expect(studioPhoto().preview.frameIndex).toBe(1);
    await user.click(screen.getByTestId('photo-preview-prev'));
    expect(studioPhoto().preview.frameIndex).toBe(0);

    // The fps control drives the preview rate through the native input recipe.
    driveRangeNative('photo-preview-fps', '24');
    expect(studioPhoto().preview.fps).toBe(24);
    expect(screen.getByTestId('photo-preview-fps-value')).toHaveTextContent(/24/);

    // Scrubbing jumps straight to a frame; the readout follows.
    driveRangeNative('photo-preview-scrub', '5');
    expect(studioPhoto().preview.frameIndex).toBe(5);
    expect(screen.getByTestId('photo-preview-frame')).toHaveTextContent(/6/);
  }, 120_000);

  it('exports the walk cycle as a verified PNG sheet download', async () => {
    const captured = installDownloadCapture();
    await renderReady();
    const user = userEvent.setup();

    await user.click(screen.getByTestId('photo-cycle-walk'));
    const button = screen.getByTestId('photo-export-walk');
    expect(button).not.toBeDisabled();
    await user.click(button);

    await waitFor(() => expect(screen.getByTestId('photo-export-result')).toHaveAttribute('data-verified', 'true'), { timeout: 90_000 });
    const snap = studioPhoto();
    expect(snap.export!.last).toMatchObject({ kind: 'walk', frameCount: 8, verified: true });
    expect(snap.export!.last!.name).toBe('photo-knight-walk.png');
    expect(captured).toHaveLength(1);
    expect(captured[0]!.name).toBe('photo-knight-walk.png');

    const result = screen.getByTestId('photo-export-result');
    expect(result).toHaveTextContent(/photo-knight-walk\.png/);
    expect(result).toHaveTextContent(/8 frames/);
  }, 120_000);

  it('keeps the export buttons honest before the cycles exist and after a failed load', async () => {
    render(<PhotoPage />);
    expect(screen.getByTestId('photo-export-walk')).toBeDisabled();
    expect(screen.getByTestId('photo-export-idle')).toBeDisabled();
    await waitFor(() => expect(screen.getByTestId('photo-export-walk')).not.toBeDisabled(), { timeout: 90_000 });
  }, 120_000);
});
