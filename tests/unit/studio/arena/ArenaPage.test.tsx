import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createImage } from '../../../../src/shared/image/rgba';
import { arenaSnapshot, resetArena } from '../../../../src/studio/arena/arenaStore';
import { resetAutomation } from '../../../../src/studio/automation';
import type { ChosenSpriteClip, ChosenSpriteProject } from '../../../../src/studio/library/types';
import { ArenaPage } from '../../../../src/studio/pages/Arena';

function clip(id: string, name: string, frames: number): ChosenSpriteClip {
  return {
    id,
    name,
    stripAssetId: null,
    requestedCount: frames,
    boxes: [],
    manualBoxes: null,
    frameAssetIds: Array.from({ length: frames }, (_, index) => `${id}-${index}`),
    frames: Array.from({ length: frames }, () => createImage(4, 8)),
    frameHashes: Array.from({ length: frames }, (_, index) => `${id}-hash-${index}`),
    fps: 8,
    loop: true,
  };
}

function project(source: 'sample' | 'saved', id: string, name: string, clips: ChosenSpriteClip[]): ChosenSpriteProject {
  return {
    source,
    id,
    name,
    anchor: null,
    strips: [],
    clips,
    alignment: { cell: { w: 4, h: 8 }, pivot: { x: 0.5, y: 1 }, horizontal: 'box-center', scaleReference: 'median', padding: 0, baselineOffset: 0 },
    preview: { fps: 8, loop: true, activeClipId: null },
    missingAssetIds: [],
  };
}

const mocks = vi.hoisted(() => ({ loadSample: vi.fn<() => Promise<ChosenSpriteProject>>() }));

vi.mock('../../../../src/studio/library/projectLoader', () => ({
  loadSampleForTool: mocks.loadSample,
  loadSavedForTool: vi.fn(),
}));
vi.mock('../../../../src/studio/components/ProjectChooser', () => ({
  ProjectChooser: ({ onSelect }: { onSelect: (chosen: ChosenSpriteProject) => void }) => (
    <button
      type="button"
      data-testid="choose-saved"
      onClick={() => onSelect(project('saved', 'saved-1', 'Knight', [clip('k-run', 'run', 6), clip('k-idle', 'idle', 2)]))}
    >
      Choose saved
    </button>
  ),
}));

const SAMPLE = project('sample', 'sample-1', 'Fox Mechanic sample', [
  clip('c-idle', 'idle', 4),
  clip('c-walk', 'walk', 4),
  clip('c-jump', 'jump', 1),
]);

beforeEach(() => {
  resetAutomation();
  resetArena();
  mocks.loadSample.mockReset().mockResolvedValue(SAMPLE);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});

afterEach(() => {
  vi.restoreAllMocks();
});

const studioArena = () => (window as unknown as { __studio: { arena: ReturnType<typeof arenaSnapshot> } }).__studio.arena;

describe('ArenaPage', () => {
  it('loads the keyless sample on arrival and lists every clip with its role', async () => {
    render(<ArenaPage />);
    await waitFor(() => expect(screen.getByTestId('arena-status')).toHaveAttribute('data-status', 'ready'));
    expect(mocks.loadSample).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('arena-project-label')).toHaveTextContent('Fox Mechanic sample');
    expect(screen.getByTestId('arena-clips')).toHaveAttribute('data-count', '3');
    expect(screen.getByTestId('arena-clip-0')).toHaveAttribute('data-clip-name', 'idle');
    expect(screen.getByTestId('arena-clip-1')).toHaveTextContent('run');
    expect(screen.getByTestId('arena-clip-2')).toHaveAttribute('data-frame-count', '1');
    expect(screen.getByTestId('arena-clip-label')).toHaveTextContent('idle');
    expect(screen.getByTestId('arena-controls')).toHaveTextContent(/Space/);

    const snap = studioArena();
    expect(snap).toMatchObject({
      status: 'ready',
      project: { source: 'sample', id: 'sample-1', name: 'Fox Mechanic sample', clipCount: 3, frameCount: 9 },
      mode: 'play',
      selected: { clipName: 'idle' },
      roles: { run: { name: 'walk' }, idle: { name: 'idle' }, jump: { name: 'jump' } },
    });
    expect(snap.clips!.map((entry) => entry.name)).toEqual(['idle', 'walk', 'jump']);
  });

  it('selects a clip from the list, then returns to play on a window key hold', async () => {
    const user = userEvent.setup();
    render(<ArenaPage />);
    await waitFor(() => expect(screen.getByTestId('arena-status')).toHaveAttribute('data-status', 'ready'));

    await user.click(screen.getByTestId('arena-clip-1'));
    expect(screen.getByTestId('arena-clip-label')).toHaveTextContent('walk');
    expect(screen.getByTestId('arena-clip-1')).toHaveAttribute('data-selected', 'true');
    expect(screen.getByTestId('arena-mode')).toHaveAttribute('data-mode', 'preview');
    expect(studioArena()).toMatchObject({ mode: 'preview', selected: { clipName: 'walk' }, player: { clip: 'walk' } });
    expect(document.activeElement).toBe(screen.getByTestId('arena-canvas'));

    const down = new KeyboardEvent('keydown', { key: 'ArrowRight', code: 'ArrowRight', bubbles: true, cancelable: true });
    act(() => {
      window.dispatchEvent(down);
    });
    expect(down.defaultPrevented).toBe(true);
    expect(studioArena()).toMatchObject({ mode: 'play', input: { right: true } });
    await waitFor(() => expect(screen.getByTestId('arena-mode')).toHaveAttribute('data-mode', 'play'));
    fireEvent.keyUp(window, { key: 'ArrowRight', code: 'ArrowRight' });
    expect(studioArena().input).toMatchObject({ right: false });
  });

  it('leaves typing in form fields alone', async () => {
    render(
      <>
        <input data-testid="field" />
        <ArenaPage />
      </>,
    );
    await waitFor(() => expect(screen.getByTestId('arena-status')).toHaveAttribute('data-status', 'ready'));
    const field = screen.getByTestId('field');
    const event = new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true });
    act(() => {
      field.dispatchEvent(event);
    });
    expect(event.defaultPrevented).toBe(false);
    expect(studioArena().input).toMatchObject({ jump: false });
  });

  it('switches to a project picked in the chooser', async () => {
    const user = userEvent.setup();
    render(<ArenaPage />);
    await waitFor(() => expect(screen.getByTestId('arena-status')).toHaveAttribute('data-status', 'ready'));
    await user.click(screen.getByTestId('choose-saved'));
    expect(screen.getByTestId('arena-project-label')).toHaveTextContent('Knight');
    expect(studioArena()).toMatchObject({
      project: { source: 'saved', id: 'saved-1', clipCount: 2, frameCount: 8 },
      roles: { run: { name: 'run' }, idle: { name: 'idle' }, jump: { name: 'jump', listed: false, frameCount: 1 } },
    });
    expect(studioArena().clips!.map((entry) => entry.name)).toEqual(['run', 'idle']);
    expect(screen.getByText(/first frame of the run clip/)).toBeInTheDocument();
  });

  it('shows an honest error with a retry when the sample cannot load', async () => {
    mocks.loadSample.mockRejectedValueOnce(new Error('The sample file demo/fox-anchor.png answered HTTP 404.'));
    const user = userEvent.setup();
    render(<ArenaPage />);
    expect(await screen.findByTestId('arena-error')).toHaveTextContent('HTTP 404');
    await user.click(screen.getByTestId('arena-retry'));
    await waitFor(() => expect(screen.getByTestId('arena-status')).toHaveAttribute('data-status', 'ready'));
  });
});

describe('ArenaPage level sections', () => {
  it('lists the marked sections and moves the player to one on click', async () => {
    const user = userEvent.setup();
    render(<ArenaPage />);
    await waitFor(() => expect(screen.getByTestId('arena-status')).toHaveAttribute('data-status', 'ready'));
    expect(screen.getByTestId('arena-sections')).toHaveAttribute('data-count', '3');
    expect(screen.getByTestId('arena-section-flat-ground')).toHaveAttribute('data-active', 'true');
    expect(screen.getByTestId('arena-section-label')).toHaveTextContent('Flat ground');

    await user.click(screen.getByTestId('arena-section-raised-platform'));
    const snap = studioArena();
    expect(snap.player).toMatchObject({ section: 'raised-platform', grounded: true, x: 1320 });
    expect(snap.camera).toMatchObject({ x: 1320 - 480, y: 0 });
    expect(screen.getByTestId('arena-section-raised-platform')).toHaveAttribute('data-active', 'true');
    expect(screen.getByTestId('arena-section-label')).toHaveTextContent('Raised platform');
    expect(screen.getByTestId('arena-camera')).toHaveTextContent('840');
    expect(document.activeElement).toBe(screen.getByTestId('arena-canvas'));
  });
});
