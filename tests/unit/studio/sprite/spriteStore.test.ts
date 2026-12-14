import { beforeEach, describe, expect, it } from 'vitest';
import type { SampleSpriteProject } from '../../../../src/studio/samples/sampleProject';
import { DEFAULT_PROJECT_NAME, useSprite } from '../../../../src/studio/sprite/spriteStore';
import { projectSnapshot, spriteSnapshot } from '../../../../src/studio/sprite/snapshots';
import { useAnchorFlow, idleGeneration } from '../../../../src/studio/sprite/anchorFlow';
import type { AnchorCandidate, AnchorStats } from '../../../../src/studio/sprite/types';
import { blank, fillRect } from '../../../fixtures/synthetic';

const STATS: AnchorStats = { transparent: 10, partial: 2, opaque: 4, content: 6, bounds: { x: 1, y: 1, w: 2, h: 3 }, touchesEdge: false };

function candidate(hash: string, source: AnchorCandidate['source'] = 'upload'): AnchorCandidate {
  const image = blank(4, 4);
  fillRect(image, 1, 1, 2, 2, [10, 20, 30, 255]);
  return { source, label: `${hash}.png`, image, hash, stats: STATS, createdAt: 1 };
}

function sampleProject(): SampleSpriteProject {
  const frame = () => blank(3, 3);
  return {
    id: 'proj-sample-1',
    name: 'Fox Mechanic sample',
    anchor: { assetId: 'asset-anchor', sampleId: 'fox-anchor', image: blank(5, 5), hash: 'a'.repeat(64), visibleHeight: 4 },
    strips: [{ assetId: 'asset-strip', sampleId: 'fox-strip-idle', image: blank(8, 2), hash: 'b'.repeat(64) }],
    clips: [
      {
        id: 'clip-idle',
        name: 'idle',
        stripAssetId: 'asset-strip',
        requestedCount: 2,
        boxes: [],
        manualBoxes: null,
        frameAssetIds: ['f1', 'f2'],
        fps: 8,
        loop: true,
        frames: [frame(), frame()],
        frameHashes: ['h1', 'h2'],
        scale: 1,
        referenceHeight: 4,
      },
      {
        id: 'clip-jump',
        name: 'jump',
        stripAssetId: 'asset-strip',
        requestedCount: 1,
        boxes: [],
        manualBoxes: null,
        frameAssetIds: ['f3'],
        fps: 12,
        loop: true,
        frames: [frame()],
        frameHashes: ['h3'],
        scale: 1,
        referenceHeight: 4,
      },
    ],
    alignment: { cell: { w: 16, h: 32 }, pivot: { x: 0.5, y: 1 }, horizontal: 'box-center', scaleReference: 'median', padding: 0, baselineOffset: 0 },
    preview: { fps: 8, loop: true, activeClipId: 'clip-idle' },
  };
}

beforeEach(() => {
  useSprite.getState().reset();
  useAnchorFlow.setState({ generation: idleGeneration(), importError: null, busy: null });
});

describe('project editing state', () => {
  it('starts as an empty unsaved project with its own id', () => {
    const state = useSprite.getState();
    expect(state.projectId).toMatch(/^proj-/);
    expect(state).toMatchObject({ name: DEFAULT_PROJECT_NAME, origin: 'new', saved: false, step: 'anchor', anchor: null, candidate: null, anchorApprovals: 0 });
    expect(state.clips).toEqual([]);
    expect(projectSnapshot()).toEqual({ id: state.projectId, name: DEFAULT_PROJECT_NAME, kind: 'sprite', clipCount: 0, frameCount: 0, saved: false });
  });

  it('approving a candidate makes it the one approved anchor with a fresh asset id', () => {
    const store = useSprite.getState();
    expect(store.approveCandidate()).toBe(false);
    store.stageCandidate(candidate('first'));
    expect(useSprite.getState().anchor).toBeNull();
    expect(useSprite.getState().approveCandidate()).toBe(true);
    const state = useSprite.getState();
    expect(state.anchor).toMatchObject({ hash: 'first', source: 'upload', assetId: expect.stringMatching(/^asset-/) });
    expect(state.candidate).toBeNull();
    expect(state.anchorApprovals).toBe(1);
  });

  it('approving a replacement replaces the anchor instead of adding a second one', () => {
    useSprite.getState().stageCandidate(candidate('first'));
    useSprite.getState().approveCandidate();
    const firstId = useSprite.getState().anchor!.assetId;

    useSprite.getState().stageCandidate(candidate('second', 'sample'));
    expect(useSprite.getState().anchor!.hash).toBe('first');
    useSprite.getState().approveCandidate();
    const state = useSprite.getState();
    expect(state.anchor).toMatchObject({ hash: 'second', source: 'sample' });
    expect(state.anchor!.assetId).not.toBe(firstId);
    expect(state.anchorApprovals).toBe(2);
    expect(spriteSnapshot().anchor).toMatchObject({ approvedCount: 1, approvals: 2, approved: { hash: 'second' } });
  });

  it('discarding a candidate leaves the approved anchor alone', () => {
    useSprite.getState().stageCandidate(candidate('keep'));
    useSprite.getState().approveCandidate();
    useSprite.getState().stageCandidate(candidate('maybe'));
    useSprite.getState().discardCandidate();
    expect(useSprite.getState().candidate).toBeNull();
    expect(useSprite.getState().anchor!.hash).toBe('keep');
  });

  it('adopting the full sample project mints fresh ids without mutating the sample, so two projects never collide', () => {
    const sample = sampleProject();
    const originalSnapshot = {
      id: sample.id,
      anchorAssetId: sample.anchor.assetId,
      stripAssetId: sample.strips[0]!.assetId,
      clipIds: sample.clips.map((c) => c.id),
      frameAssetIds: sample.clips.flatMap((c) => c.frameAssetIds),
      activeClipId: sample.preview.activeClipId,
    };

    useSprite.getState().adoptSampleProject(sample, STATS);
    const first = useSprite.getState();
    expect(first.projectId).toMatch(/^proj-/);
    expect(first.projectId).not.toBe(sample.id);
    expect(first).toMatchObject({ name: 'Fox Mechanic sample', origin: 'sample-project', saved: false });
    expect(first.anchor).toMatchObject({ source: 'sample-project', sampleId: 'fox-anchor', hash: 'a'.repeat(64) });
    expect(first.anchor!.assetId).not.toBe(sample.anchor.assetId);
    expect(first.strips[0]!.assetId).not.toBe(sample.strips[0]!.assetId);
    expect(first.clips.map((clip) => clip.name)).toEqual(['idle', 'jump']);
    expect(first.clips[0]!.stripAssetId).toBe(first.strips[0]!.assetId);
    expect(first.clips[1]!.stripAssetId).toBe(first.strips[0]!.assetId);
    expect(first.alignment.cell).toEqual({ w: 16, h: 32 });
    expect(first.preview.activeClipId).toBe(first.clips[0]!.id);
    expect(projectSnapshot()).toMatchObject({ id: first.projectId, clipCount: 2, frameCount: 3, saved: false });
    expect(spriteSnapshot().preview).toMatchObject({ clip: 'idle', fps: 8, playing: false });

    // Adopting the same memoized sample a second time creates completely disjoint ids
    useSprite.getState().adoptSampleProject(sample, STATS);
    const second = useSprite.getState();
    expect(second.projectId).not.toBe(first.projectId);
    const firstAssets = new Set([first.anchor!.assetId, ...first.strips.map((s) => s.assetId), ...first.clips.flatMap((c) => c.frameAssetIds)]);
    const secondAssets = [second.anchor!.assetId, ...second.strips.map((s) => s.assetId), ...second.clips.flatMap((c) => c.frameAssetIds)];
    for (const id of secondAssets) expect(firstAssets.has(id)).toBe(false);

    // Memoized sample object was not mutated
    expect({
      id: sample.id,
      anchorAssetId: sample.anchor.assetId,
      stripAssetId: sample.strips[0]!.assetId,
      clipIds: sample.clips.map((c) => c.id),
      frameAssetIds: sample.clips.flatMap((c) => c.frameAssetIds),
      activeClipId: sample.preview.activeClipId,
    }).toEqual(originalSnapshot);
  });

  it('markSaved preserves projectId and stamps saved state until the next edit', () => {
    useSprite.getState().adoptSampleProject(sampleProject(), STATS);
    const id = useSprite.getState().projectId;
    useSprite.getState().markSaved({ name: 'Contract Hub Project', createdAt: 1000, updatedAt: 2000 });
    expect(useSprite.getState()).toMatchObject({ projectId: id, name: 'Contract Hub Project', saved: true, createdAt: 1000, updatedAt: 2000 });
    expect(projectSnapshot().saved).toBe(true);
    useSprite.getState().setName('Edited Name');
    expect(useSprite.getState().saved).toBe(false);
  });

  it('reset begins a new project with a new id and forgets the old work', () => {
    useSprite.getState().adoptSampleProject(sampleProject(), STATS);
    const before = useSprite.getState().projectId;
    useSprite.getState().reset();
    const state = useSprite.getState();
    expect(state.projectId).not.toBe(before);
    expect(state).toMatchObject({ anchor: null, clips: [], strips: [], origin: 'new', anchorApprovals: 0 });
    expect(state.alignment.cell).toBeNull();
  });

  it('the automation snapshots carry ids, sizes and hashes but never pixels', () => {
    useSprite.getState().adoptSampleProject(sampleProject(), STATS);
    useSprite.getState().stageCandidate(candidate('pending'));
    const text = JSON.stringify({ sprite: spriteSnapshot(), project: projectSnapshot() });
    expect(text).toContain('pending');
    expect(text).not.toMatch(/"data"/);
    expect(text.length).toBeLessThan(6000);
    expect(spriteSnapshot().anchor.candidate).toMatchObject({ width: 4, height: 4, hash: 'pending', stats: STATS });
    expect(spriteSnapshot().ledger.projectId).toBe(useSprite.getState().projectId);
  });
});
