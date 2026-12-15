import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createImage } from '../../../../src/shared/image/rgba';
import { resetAutomation } from '../../../../src/studio/automation';
import type { ChosenSpriteProject } from '../../../../src/studio/library/types';
import { RelightPage } from '../../../../src/studio/pages/Relight';
import { relightSnapshot, resetRelight, useRelight } from '../../../../src/studio/relight/relightStore';

const mocks = vi.hoisted(() => {
  const image = { width: 2, height: 2, data: new Uint8ClampedArray(16).fill(255) };
  const scene = {
    setLighting: vi.fn(),
    setSprite: vi.fn(),
    start: vi.fn(),
    resize: vi.fn(),
    dispose: vi.fn(),
    hitLight: vi.fn(() => 0),
    worldFromPointer: vi.fn(() => [1, 0.5, 3] as [number, number, number]),
  };
  return {
    scene,
    constructor: vi.fn(function () { return scene; }),
    call: vi.fn(async () => ({ image, hash: 'normal-hash' })),
    project: {
      source: 'sample',
      id: 'p1',
      name: 'Test sprite',
      anchor: { assetId: 'anchor', image, hash: 'diffuse-hash', label: 'Test anchor' },
      strips: [],
    } as unknown as ChosenSpriteProject,
  };
});

vi.mock('../../../../src/studio/relight/RelightScene', () => ({ RelightScene: mocks.constructor }));
vi.mock('../../../../src/studio/sprite/pipeline', () => ({
  pipelineClient: () => ({ call: mocks.call, terminate: vi.fn() }),
}));
vi.mock('../../../../src/studio/components/ProjectChooser', () => ({
  ProjectChooser: ({ onSelect }: { onSelect: (project: ChosenSpriteProject) => void }) => (
    <button type="button" data-testid="choose" onClick={() => onSelect(mocks.project)}>Choose</button>
  ),
}));
vi.mock('../../../../src/studio/components/RgbaCanvas', () => ({
  RgbaCanvas: ({ testId }: { testId: string }) => <canvas data-testid={testId} />,
}));

class ResizeObserverStub {
  observe() {}
  disconnect() {}
}
vi.stubGlobal('ResizeObserver', ResizeObserverStub);

beforeEach(() => {
  resetAutomation();
  resetRelight();
  vi.clearAllMocks();
  mocks.project.strips = [];
  useRelight.getState().setNormalSource('fallback');
});

describe('RelightPage', () => {
  it('constructs WebGL only after the chooser mounts the canvas, then lights and drags the sprite', async () => {
    render(<RelightPage />);
    expect(mocks.constructor).not.toHaveBeenCalled();

    await userEvent.click(screen.getByTestId('choose'));
    await waitFor(() => expect(mocks.constructor).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(mocks.scene.setSprite).toHaveBeenCalled());
    expect(mocks.scene.start).toHaveBeenCalled();
    expect(relightSnapshot().normalStatus).toBe('ready');

    await userEvent.click(screen.getByTestId('relight-preset-noir'));
    expect(relightSnapshot().lights).toHaveLength(3);
    await userEvent.click(screen.getByTestId('relight-preset-golden'));
    expect(relightSnapshot().lights).toHaveLength(2);

    const canvas = screen.getByTestId('relight-canvas');
    canvas.setPointerCapture = vi.fn();
    canvas.releasePointerCapture = vi.fn();
    canvas.hasPointerCapture = vi.fn(() => true);
    fireEvent.pointerDown(canvas, { pointerId: 1, clientX: 20, clientY: 30 });
    expect(relightSnapshot().dragging).toBe(true);
    fireEvent.pointerMove(canvas, { pointerId: 1, clientX: 90, clientY: 80 });
    expect(relightSnapshot().lights[0]!.position).toEqual([1, 0.5, 3]);
    expect(relightSnapshot().pointer).toMatchObject({ clientX: 90, clientY: 80 });
    fireEvent.pointerUp(canvas, { pointerId: 1 });
    expect(relightSnapshot().dragging).toBe(false);
  });

  it('uses independent normal-map identities when the selected strip changes', async () => {
    const walk = createImage(4, 2);
    mocks.project.strips = [{
      assetId: 'strip-walk',
      image: walk,
      hash: 'walk',
      label: 'Walk',
      requestedCount: 1,
    }];
    render(<RelightPage />);
    await userEvent.click(screen.getByTestId('choose'));
    await waitFor(() => expect(relightSnapshot().normalStatus).toBe('ready'));
    await userEvent.selectOptions(screen.getByTestId('relight-sprite-select'), 'strip-walk');
    await waitFor(() => expect(relightSnapshot().sprite?.kind).toBe('strip'));
    await waitFor(() => expect(relightSnapshot().normalStatus).toBe('ready'));
    expect(mocks.call).toHaveBeenCalledWith('inflateNormals', expect.objectContaining({ sprite: walk }));
  });
});
