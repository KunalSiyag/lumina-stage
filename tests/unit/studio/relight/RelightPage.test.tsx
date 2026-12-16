import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GeminiError, type GeminiRequest, type GeminiResult } from '../../../../src/shared/gemini';
import { createImage, type RgbaImage } from '../../../../src/shared/image/rgba';
import { resetAutomation } from '../../../../src/studio/automation';
import type { ChosenSpriteProject } from '../../../../src/studio/library/types';
import { RelightPage } from '../../../../src/studio/pages/Relight';
import { relightSnapshot, resetRelight, useRelight } from '../../../../src/studio/relight/relightStore';

type MockPipelinePayload = {
  bytes?: Uint8Array;
  image?: RgbaImage;
  rawNormal?: RgbaImage;
  options?: { flipGreen: boolean };
};
type MockNormalResult = { image: RgbaImage; hash: string };

const mocks = vi.hoisted(() => {
  const image: RgbaImage = { width: 2, height: 2, data: new Uint8ClampedArray(16).fill(255) };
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
    image,
    scene,
    constructor: vi.fn(function () { return scene; }),
    call: vi.fn<(operation: string, payload: MockPipelinePayload) => Promise<MockNormalResult>>(),
    generate: vi.fn<(request: GeminiRequest, options?: { projectId?: string }) => Promise<GeminiResult>>(),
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
vi.mock('../../../../src/shared/gemini', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../src/shared/gemini')>()),
  generate: mocks.generate,
}));
vi.mock('../../../../src/studio/sprite/pipeline', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../src/studio/sprite/pipeline')>()),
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

function filledImage(width: number, height: number, value: number) {
  const image = createImage(width, height);
  image.data.fill(value);
  return image;
}

function mockNormalOperations(
  hold?: (identity: number, flipGreen: boolean, result: MockNormalResult) => Promise<MockNormalResult> | null,
) {
  const converted = new Map<string, ReturnType<typeof createImage>>();
  mocks.call.mockImplementation(async (
    operation: string,
    payload: MockPipelinePayload,
  ): Promise<MockNormalResult> => {
    if (operation === 'encodePng') {
      return { bytes: new Uint8Array([payload.image?.width ?? 0]) } as unknown as MockNormalResult;
    }
    if (operation === 'decode') {
      const identity = payload.bytes?.[0] ?? 0;
      return { image: filledImage(2, 2, identity), hash: `decoded-${identity}` };
    }
    if (operation === 'convertNormals') {
      const identity = payload.rawNormal?.data[0] ?? 0;
      const flipGreen = payload.options?.flipGreen ?? false;
      const key = `${identity}:${flipGreen}`;
      let image = converted.get(key);
      if (!image) {
        image = filledImage(2, 2, identity + (flipGreen ? 20 : 10));
        converted.set(key, image);
      }
      const result = { image, hash: `converted-${identity}-${flipGreen ? 'flipped' : 'direct'}` };
      return hold?.(identity, flipGreen, result) ?? result;
    }
    return { image: filledImage(2, 2, 90), hash: 'fallback-hash' };
  });
  return converted;
}

/** What a completed call hands back: one PNG whose first byte stands for its content in the pipeline mock. */
function returned(identity: number, operation: GeminiRequest['operation'] = 'normal'): GeminiResult {
  return {
    images: [{ mimeType: 'image/png', data: btoa(String.fromCharCode(identity)) }],
    texts: [],
    interactionId: 'v1_test',
    ledger: {
      id: 'entry',
      operation,
      model: 'gemini-nano-banana-3',
      timestamp: 0,
      durationMs: 1,
      imageSize: '2K',
      referenceCount: 1,
      source: 'byok',
      httpStatus: 200,
      code: null,
      ok: true,
      estimatedCostUsd: 0.0521,
      chargedCostUsd: 0.0521,
      projectId: 'p1',
    },
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function addWalkStrip() {
  const walk = filledImage(4, 2, 40);
  mocks.project.strips = [{ assetId: 'strip-walk', image: walk, hash: 'walk', label: 'Walk', requestedCount: 1 }];
  return walk;
}

beforeEach(() => {
  resetAutomation();
  resetRelight();
  vi.clearAllMocks();
  mocks.call.mockReset().mockImplementation(async (operation) =>
    operation === 'encodePng'
      ? ({ bytes: new Uint8Array([1]) } as unknown as MockNormalResult)
      : { image: mocks.image, hash: 'normal-hash' });
  mocks.project.strips = [];
  mocks.project.clips = [];
  mocks.generate.mockReset();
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

  it('renders and hashes a replacement painted map under both green conventions', async () => {
    const converted = mockNormalOperations();

    const user = userEvent.setup();
    render(<RelightPage />);
    await user.click(screen.getByTestId('choose'));
    await waitFor(() => expect(relightSnapshot().normalHash).toBe('fallback-hash'));

    await user.upload(
      screen.getByTestId('relight-normal-upload'),
      new File([new Uint8Array([1])], 'first.png', { type: 'image/png' }),
    );
    await waitFor(() => expect(relightSnapshot().normalHash).toBe('converted-1-direct'));

    await user.click(screen.getByTestId('relight-flip-green'));
    await waitFor(() => expect(relightSnapshot().normalHash).toBe('converted-1-flipped'));
    await user.click(screen.getByTestId('relight-flip-green'));
    await waitFor(() => expect(relightSnapshot().normalHash).toBe('converted-1-direct'));

    await user.upload(
      screen.getByTestId('relight-normal-upload'),
      new File([new Uint8Array([2])], 'second.png', { type: 'image/png' }),
    );
    await waitFor(() => expect(relightSnapshot().normalHash).toBe('converted-2-direct'));
    await waitFor(() => expect(mocks.scene.setSprite).toHaveBeenLastCalledWith(
      mocks.project.anchor!.image,
      converted.get('2:false'),
    ));

    await user.click(screen.getByTestId('relight-flip-green'));
    await waitFor(() => expect(relightSnapshot().normalHash).toBe('converted-2-flipped'));
    await waitFor(() => expect(mocks.scene.setSprite).toHaveBeenLastCalledWith(
      mocks.project.anchor!.image,
      converted.get('2:true'),
    ));

    await user.click(screen.getByTestId('relight-flip-green'));
    await waitFor(() => expect(relightSnapshot().normalHash).toBe('converted-2-direct'));
    expect(mocks.call.mock.calls.filter(([operation]) => operation === 'convertNormals')).toHaveLength(4);
  });

  it('does not let an in-flight conversion overwrite its replacement', async () => {
    let releaseStale!: (result: MockNormalResult) => void;
    const stale = new Promise<MockNormalResult>((resolve) => { releaseStale = resolve; });
    let staleResult: MockNormalResult | null = null;
    mockNormalOperations((identity, flipGreen, result) => {
      if (identity === 1 && flipGreen) {
        staleResult = result;
        return stale;
      }
      return null;
    });

    const user = userEvent.setup();
    render(<RelightPage />);
    await user.click(screen.getByTestId('choose'));
    await waitFor(() => expect(relightSnapshot().normalHash).toBe('fallback-hash'));
    await user.upload(
      screen.getByTestId('relight-normal-upload'),
      new File([new Uint8Array([1])], 'first.png', { type: 'image/png' }),
    );
    await waitFor(() => expect(relightSnapshot().normalHash).toBe('converted-1-direct'));

    await user.click(screen.getByTestId('relight-flip-green'));
    await waitFor(() => expect(staleResult).not.toBeNull());
    await user.upload(
      screen.getByTestId('relight-normal-upload'),
      new File([new Uint8Array([2])], 'second.png', { type: 'image/png' }),
    );
    await waitFor(() => expect(relightSnapshot().normalHash).toBe('converted-2-flipped'));

    await act(async () => {
      releaseStale(staleResult!);
      await stale;
    });
    await user.click(screen.getByTestId('relight-flip-green'));
    await waitFor(() => expect(relightSnapshot().normalHash).toBe('converted-2-direct'));
    await user.click(screen.getByTestId('relight-flip-green'));
    await waitFor(() => expect(relightSnapshot().normalHash).toBe('converted-2-flipped'));
  });
});

describe('RelightPage normal-map generation', () => {
  it('sends the selected strip through the shared client and shows its converted map under both conventions', async () => {
    const walk = addWalkStrip();
    mockNormalOperations();
    mocks.generate.mockResolvedValue(returned(7));
    const user = userEvent.setup();
    render(<RelightPage />);
    await user.click(screen.getByTestId('choose'));
    await waitFor(() => expect(relightSnapshot().normalHash).toBe('fallback-hash'));
    await user.selectOptions(screen.getByTestId('relight-sprite-select'), 'strip-walk');
    await waitFor(() => expect(relightSnapshot().normalStatus).toBe('ready'));

    expect(screen.getByTestId('relight-generate')).toHaveTextContent('$0.0521');
    await user.click(screen.getByTestId('relight-generate'));

    await waitFor(() => expect(relightSnapshot().normalHash).toBe('converted-7-direct'));
    expect(mocks.generate).toHaveBeenCalledTimes(1);
    const [request, options] = mocks.generate.mock.calls[0]!;
    expect(request).toMatchObject({ operation: 'normal', imageSize: '2K', referenceCount: 1 });
    expect(options).toEqual({ projectId: 'p1' });
    expect(mocks.call).toHaveBeenCalledWith('encodePng', { image: walk });
    expect(relightSnapshot()).toMatchObject({
      normalSource: 'painted',
      normalOrigin: 'generated',
      generation: { status: 'succeeded', target: { spriteKey: 'strip-walk', projectId: 'p1' } },
    });
    await waitFor(() => expect(mocks.scene.setSprite).toHaveBeenLastCalledWith(walk, expect.anything()));

    await user.click(screen.getByTestId('relight-flip-green'));
    await waitFor(() => expect(relightSnapshot().normalHash).toBe('converted-7-flipped'));
  });

  it('keeps the current map and makes one call when Google rejects the key', async () => {
    mocks.generate.mockRejectedValue(
      new GeminiError('auth', 'API key not valid. Please pass a valid API key.', {
        status: 400,
        code: 'API_KEY_INVALID',
        upstreamMessage: 'API key not valid. Please pass a valid API key.',
      }),
    );
    const user = userEvent.setup();
    render(<RelightPage />);
    await user.click(screen.getByTestId('choose'));
    await waitFor(() => expect(relightSnapshot().normalHash).toBe('normal-hash'));
    const rendered = mocks.scene.setSprite.mock.calls.length;

    await user.click(screen.getByTestId('relight-generate'));

    const banner = await screen.findByTestId('relight-generate-error');
    expect(banner).toHaveAttribute('data-kind', 'auth');
    expect(screen.getByTestId('relight-generate-error-meta')).toHaveTextContent('HTTP 400 · API_KEY_INVALID');
    expect(screen.getByTestId('relight-generate-error-kept')).toHaveTextContent(/current normal map/i);
    expect(mocks.generate).toHaveBeenCalledTimes(1);
    expect(relightSnapshot()).toMatchObject({
      normalSource: 'fallback',
      normalStatus: 'ready',
      normalHash: 'normal-hash',
      generation: { status: 'failed', failure: { kind: 'auth', status: 400, code: 'API_KEY_INVALID' } },
    });
    expect(mocks.scene.setSprite).toHaveBeenCalledTimes(rendered);
    expect(screen.getByTestId('relight-generate')).toBeEnabled();
  });

  it('explains a missing key and offers the local map without touching the preview', async () => {
    mocks.generate.mockRejectedValue(new GeminiError('missing_key', 'No Gemini API key is available.', { code: 'missing_key' }));
    const user = userEvent.setup();
    render(<RelightPage />);
    await user.click(screen.getByTestId('choose'));
    await waitFor(() => expect(relightSnapshot().normalStatus).toBe('ready'));
    useRelight.getState().setNormalSource('painted');
    await waitFor(() => expect(relightSnapshot().normalStatus).toBe('error'));

    await user.click(screen.getByTestId('relight-generate'));
    expect(await screen.findByTestId('relight-generate-error-message')).toHaveTextContent(/Nothing was sent to Google/);
    expect(screen.queryByTestId('relight-generate-error-meta')).toBeNull();
    expect(screen.getByTestId('relight-generate-error-key')).toBeInTheDocument();
    await user.click(screen.getByTestId('relight-generate-error-sample'));
    await waitFor(() => expect(relightSnapshot()).toMatchObject({ normalSource: 'fallback', normalStatus: 'ready' }));
    expect(screen.queryByTestId('relight-generate-error')).toBeNull();
  });

  it('allows one request at a time', async () => {
    const pending = deferred<GeminiResult>();
    mocks.generate.mockReturnValue(pending.promise);
    mockNormalOperations();
    const user = userEvent.setup();
    render(<RelightPage />);
    await user.click(screen.getByTestId('choose'));
    await waitFor(() => expect(relightSnapshot().normalStatus).toBe('ready'));

    await user.click(screen.getByTestId('relight-generate'));
    await waitFor(() => expect(screen.getByTestId('relight-generate')).toBeDisabled());
    fireEvent.click(screen.getByTestId('relight-generate'));
    expect(mocks.generate).toHaveBeenCalledTimes(1);
    expect(relightSnapshot().generation.status).toBe('running');

    await act(async () => {
      pending.resolve(returned(5));
      await pending.promise;
    });
    await waitFor(() => expect(relightSnapshot().normalHash).toBe('converted-5-direct'));
    expect(screen.getByTestId('relight-generate')).toBeEnabled();
  });

  it('lands a late result on its own sprite and leaves the current selection alone', async () => {
    addWalkStrip();
    const pending = deferred<GeminiResult>();
    mocks.generate.mockReturnValue(pending.promise);
    mockNormalOperations();
    const user = userEvent.setup();
    render(<RelightPage />);
    await user.click(screen.getByTestId('choose'));
    await waitFor(() => expect(relightSnapshot().normalHash).toBe('fallback-hash'));
    await user.selectOptions(screen.getByTestId('relight-sprite-select'), 'strip-walk');
    await waitFor(() => expect(relightSnapshot().normalStatus).toBe('ready'));
    await user.click(screen.getByTestId('relight-generate'));
    await user.selectOptions(screen.getByTestId('relight-sprite-select'), 'anchor');
    await waitFor(() => expect(relightSnapshot()).toMatchObject({ sprite: { key: 'anchor' }, normalStatus: 'ready' }));

    await act(async () => {
      pending.resolve(returned(8));
      await pending.promise;
    });
    await waitFor(() => expect(relightSnapshot().generation.status).toBe('succeeded'));
    expect(relightSnapshot()).toMatchObject({ sprite: { key: 'anchor' }, normalSource: 'fallback', normalHash: 'fallback-hash' });

    await user.selectOptions(screen.getByTestId('relight-sprite-select'), 'strip-walk');
    await user.click(screen.getByTestId('relight-normal-painted'));
    await waitFor(() => expect(relightSnapshot().normalHash).toBe('converted-8-direct'));
    expect(relightSnapshot().normalOrigin).toBe('generated');
  });

  it('keeps a map imported while the request was running', async () => {
    const pending = deferred<GeminiResult>();
    mocks.generate.mockReturnValue(pending.promise);
    mockNormalOperations();
    const user = userEvent.setup();
    render(<RelightPage />);
    await user.click(screen.getByTestId('choose'));
    await waitFor(() => expect(relightSnapshot().normalHash).toBe('fallback-hash'));
    await user.click(screen.getByTestId('relight-generate'));
    await user.upload(
      screen.getByTestId('relight-normal-upload'),
      new File([new Uint8Array([3])], 'mine.png', { type: 'image/png' }),
    );
    await waitFor(() => expect(relightSnapshot().normalHash).toBe('converted-3-direct'));

    await act(async () => {
      pending.resolve(returned(9));
      await pending.promise;
    });
    await waitFor(() => expect(relightSnapshot().generation.status).toBe('discarded'));
    expect(screen.getByTestId('relight-generate-notice')).toHaveTextContent(/imported/i);
    expect(relightSnapshot()).toMatchObject({ normalHash: 'converted-3-direct', normalOrigin: 'upload' });
    expect(mocks.call.mock.calls.some(([operation, payload]) => operation === 'convertNormals' && payload.rawNormal?.data[0] === 9)).toBe(false);
  });

  it('drops a result whose project was chosen again while it ran', async () => {
    const pending = deferred<GeminiResult>();
    mocks.generate.mockReturnValue(pending.promise);
    mockNormalOperations();
    const user = userEvent.setup();
    render(<RelightPage />);
    await user.click(screen.getByTestId('choose'));
    await waitFor(() => expect(relightSnapshot().normalHash).toBe('fallback-hash'));
    await user.click(screen.getByTestId('relight-generate'));
    await user.click(screen.getByTestId('choose'));
    await waitFor(() => expect(relightSnapshot().normalStatus).toBe('ready'));

    await act(async () => {
      pending.resolve(returned(6));
      await pending.promise;
    });
    await waitFor(() => expect(relightSnapshot().generation.status).toBe('discarded'));
    expect(relightSnapshot()).toMatchObject({ normalSource: 'fallback', normalHash: 'fallback-hash' });
  });
});

describe('RelightPage clip frames', () => {
  function addClips() {
    const idle = [filledImage(3, 4, 11), filledImage(3, 4, 12)];
    const jump = [filledImage(3, 4, 21)];
    mocks.project.clips = [
      { id: 'c-idle', name: 'idle', frames: idle, frameHashes: ['idle-0', 'idle-1'], frameAssetIds: ['fa', 'fb'], fps: 8, loop: true },
      { id: 'c-jump', name: 'jump', frames: jump, frameHashes: ['jump-0'], frameAssetIds: ['fc'], fps: 12, loop: false },
    ] as unknown as ChosenSpriteProject['clips'];
    return { idle, jump };
  }

  it('reports the project clip and frame counts and lists every frame for selection', async () => {
    addClips();
    const user = userEvent.setup();
    render(<RelightPage />);
    await user.click(screen.getByTestId('choose'));
    await waitFor(() => expect(relightSnapshot().normalStatus).toBe('ready'));
    expect(relightSnapshot().project).toMatchObject({
      id: 'p1',
      name: 'Test sprite',
      clipCount: 2,
      frameCount: 3,
      clips: [
        { id: 'c-idle', name: 'idle', frameCount: 2 },
        { id: 'c-jump', name: 'jump', frameCount: 1 },
      ],
    });
    expect(screen.getByTestId('relight-frames')).toHaveAttribute('data-count', '3');
    expect(screen.getByTestId('relight-frame-0-1')).toHaveAttribute('data-clip-name', 'idle');
    expect(screen.getByTestId('relight-frame-1-0')).toHaveAttribute('data-selected', 'false');
    const values = Array.from((screen.getByTestId('relight-sprite-select') as HTMLSelectElement).options).map((option) => option.value);
    expect(values).toEqual(['anchor', 'frame:c-idle:0', 'frame:c-idle:1', 'frame:c-jump:0']);
  });

  it('previews a selected frame with a local normal map when it has no painted one', async () => {
    const { idle, jump } = addClips();
    const user = userEvent.setup();
    render(<RelightPage />);
    await user.click(screen.getByTestId('choose'));
    await waitFor(() => expect(relightSnapshot().normalStatus).toBe('ready'));
    useRelight.getState().setNormalSource('painted');
    await waitFor(() => expect(relightSnapshot().normalStatus).toBe('error'));

    await user.click(screen.getByTestId('relight-frame-0-1'));
    await waitFor(() => expect(relightSnapshot().normalStatus).toBe('ready'));
    expect(relightSnapshot()).toMatchObject({
      normalSource: 'fallback',
      sprite: { key: 'frame:c-idle:1', kind: 'frame', clipId: 'c-idle', clipName: 'idle', frameIndex: 1, frameCount: 2, hash: 'idle-1' },
    });
    expect(mocks.call).toHaveBeenCalledWith('inflateNormals', expect.objectContaining({ sprite: idle[1] }));
    await waitFor(() => expect(mocks.scene.setSprite).toHaveBeenLastCalledWith(idle[1], mocks.image));
    expect(screen.getByTestId('relight-frame-0-1')).toHaveAttribute('data-selected', 'true');
    expect(screen.getByTestId('relight-selected-label')).toHaveTextContent('idle · frame 2/2');

    await user.selectOptions(screen.getByTestId('relight-sprite-select'), 'frame:c-jump:0');
    await waitFor(() => expect(mocks.scene.setSprite).toHaveBeenLastCalledWith(jump[0], mocks.image));
    expect(relightSnapshot().sprite).toMatchObject({ clipName: 'jump', frameIndex: 0, frameCount: 1, hash: 'jump-0' });
    expect(screen.getByTestId('relight-generate')).toHaveTextContent('$0.0353');
  });
});

describe('RelightPage lifecycle', () => {
  it('forgets the chosen project when the page closes, so the snapshot matches the screen', async () => {
    const user = userEvent.setup();
    const view = render(<RelightPage />);
    await user.click(screen.getByTestId('choose'));
    await waitFor(() => expect(relightSnapshot().normalStatus).toBe('ready'));
    useRelight.getState().applyPreset('noir');
    view.unmount();
    expect(relightSnapshot()).toMatchObject({ project: null, sprite: null, normalStatus: 'idle', normalHash: null, preset: 'noir' });
  });
});
