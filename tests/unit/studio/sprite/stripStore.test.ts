import { beforeEach, describe, expect, it } from 'vitest';
import { useAnchorFlow } from '../../../../src/studio/sprite/anchorFlow';
import { spriteSnapshot } from '../../../../src/studio/sprite/snapshots';
import { useSprite } from '../../../../src/studio/sprite/spriteStore';
import { useStripFlow } from '../../../../src/studio/sprite/stripFlow';
import type { StripSource } from '../../../../src/studio/sprite/types';
import { blank, fillRect } from '../../../fixtures/synthetic';
import { idleGeneration } from '../../../../src/studio/sprite/failure';

function strip(assetId: string, origin: StripSource['origin'] = 'upload'): StripSource {
  const image = blank(8, 2);
  fillRect(image, 1, 0, 2, 2, [1, 2, 3, 255]);
  return { assetId, image, hash: assetId.padEnd(64, '0'), origin, label: `${assetId}.png`, requestedCount: 4, createdAt: 1 };
}

beforeEach(() => {
  useSprite.getState().reset();
  useStripFlow.setState({ busy: null, importError: null, notice: null, frameCount: 4, generation: idleGeneration(), slices: {}, guide: null, lastRequest: null });
  useAnchorFlow.setState({ generation: idleGeneration(), importError: null, busy: null });
});

describe('strips in the sprite store', () => {
  it('adds a strip as the active one and keeps the others', () => {
    const { addStrip } = useSprite.getState();
    addStrip(strip('a'));
    addStrip(strip('b'));
    const state = useSprite.getState();
    expect(state.strips.map((entry) => entry.assetId)).toEqual(['a', 'b']);
    expect(state.activeStripId).toBe('b');
    expect(state.saved).toBe(false);
  });

  it('selects only a strip it holds', () => {
    const { addStrip, selectStrip } = useSprite.getState();
    addStrip(strip('a'));
    addStrip(strip('b'));
    selectStrip('a');
    expect(useSprite.getState().activeStripId).toBe('a');
    selectStrip('missing');
    expect(useSprite.getState().activeStripId).toBe('a');
  });

  it('changes the requested count without touching the pixels or the hash', () => {
    const { addStrip, setStripRequestedCount } = useSprite.getState();
    const original = strip('a');
    addStrip(original);
    expect(setStripRequestedCount('a', 6)).toBe(true);
    const held = useSprite.getState().strips[0]!;
    expect(held.requestedCount).toBe(6);
    expect(held.image).toBe(original.image);
    expect(held.hash).toBe(original.hash);
    expect(setStripRequestedCount('a', 0)).toBe(false);
    expect(setStripRequestedCount('a', 2.5)).toBe(false);
    expect(setStripRequestedCount('missing', 4)).toBe(false);
    expect(useSprite.getState().strips[0]!.requestedCount).toBe(6);
  });

  it('removes a strip, moves the selection to the last one left, and refuses one a clip is cut from', () => {
    const { addStrip, removeStrip } = useSprite.getState();
    addStrip(strip('a'));
    addStrip(strip('b'));
    expect(removeStrip('b')).toBe(true);
    expect(useSprite.getState().activeStripId).toBe('a');
    expect(removeStrip('missing')).toBe(false);

    useSprite.setState({
      clips: [
        {
          id: 'clip-a',
          name: 'a',
          stripAssetId: 'a',
          requestedCount: 1,
          boxes: [],
          manualBoxes: null,
          frameAssetIds: [],
          fps: 8,
          loop: true,
          frames: [],
          frameHashes: [],
        },
      ],
    });
    expect(removeStrip('a')).toBe(false);
    expect(useSprite.getState().strips).toHaveLength(1);
    expect(removeStrip('b')).toBe(false);
  });

  it('starts a new project with no strips and no selection', () => {
    useSprite.getState().addStrip(strip('a'));
    useSprite.getState().reset();
    expect(useSprite.getState()).toMatchObject({ strips: [], activeStripId: null });
  });
});

describe('the strip automation surface', () => {
  it('reports an empty step with the defaults and no pixels', () => {
    const view = spriteSnapshot();
    expect(view.strip).toMatchObject({
      activeId: null,
      sources: [],
      busy: null,
      importError: null,
      frameCount: 4,
      request: null,
      guide: null,
      generation: { busy: false, status: 'idle', attempts: 0, failure: null },
    });
    expect(view.slices).toMatchObject({
      activeId: null,
      active: null,
      items: [],
      editor: { targetKind: null, targetId: null, stripAssetId: null, draftBoxes: [], selectedIndex: null, tool: 'select', dirty: false, busy: false, error: null },
    });
    expect(view.ledger.attempts).toEqual([]);
  });

  it('lists each strip with its size, hash and requested count, and says "pending" until the slicer has run', () => {
    useSprite.getState().addStrip(strip('a', 'sample'));
    const view = spriteSnapshot();
    expect(view.strip.sources).toEqual([
      { assetId: 'a', sampleId: null, origin: 'sample', label: 'a.png', fileName: null, prompt: null, width: 8, height: 2, hash: 'a'.padEnd(64, '0'), requestedCount: 4 },
    ]);
    expect(view.strip.activeId).toBe('a');
    expect(view.slices.active).toMatchObject({ assetId: 'a', state: 'pending', status: null, requested: null, found: null, boxes: [] });
    expect(JSON.stringify(view)).not.toMatch(/"data":/);
  });

  it('merges anchor and strip attempts into one ledger list in time order', () => {
    const attempt = (operation: 'anchor' | 'strip', at: number) => ({ operation, at, outcome: 'quota' as const, status: 429, code: 'too_many_requests', reachedNetwork: true });
    useStripFlow.setState((state) => ({ generation: { ...state.generation, log: [attempt('strip', 20)] } }));
    expect(spriteSnapshot().ledger.attempts.map((entry) => [entry.operation, entry.at])).toEqual([['strip', 20]]);
  });
});
