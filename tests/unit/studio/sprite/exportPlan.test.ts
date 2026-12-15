import { describe, expect, it } from 'vitest';
import { DEFAULT_ALIGNMENT, DEFAULT_PREVIEW } from '../../../../src/shared/store/projects';
import {
  buildExportPlan,
  buildExportRequest,
  clampExportColumns,
  defaultBaseName,
  resolveBaseName,
  resolveSelectedClip,
} from '../../../../src/studio/sprite/exportPlan';
import type { EditorClip, SpriteProjectState } from '../../../../src/studio/sprite/types';
import { blank, fillRect } from '../../../fixtures/synthetic';

function makeClip(id: string, name: string, count: number, fps: number, loop: boolean, size = 32): EditorClip {
  const frames = Array.from({ length: count }, (_, i) => {
    const img = blank(size, size);
    fillRect(img, 2 + i, 2, 8, 8, [20 * (i + 1), 120, 200, 255]);
    return img;
  });
  return {
    id,
    name,
    stripAssetId: null,
    requestedCount: count,
    boxes: [],
    manualBoxes: null,
    frameAssetIds: frames.map((_, i) => `asset-${id}-${i}`),
    fps,
    loop,
    frames,
    frameHashes: frames.map((_, i) => `${id}-hash-${i}`),
  };
}

function makeProjectState(clips: EditorClip[], overrides: Partial<SpriteProjectState> = {}): SpriteProjectState {
  const first = clips[0]?.frames[0];
  return {
    projectId: 'proj-test-1',
    name: 'Fox Mechanic sample',
    origin: 'sample-project',
    saved: false,
    persisted: false,
    createdAt: null,
    updatedAt: null,
    step: 'export',
    anchor: null,
    anchorApprovals: 1,
    candidate: null,
    strips: [],
    activeStripId: null,
    clips,
    alignment: {
      ...structuredClone(DEFAULT_ALIGNMENT),
      cell: first ? { w: first.width, h: first.height } : null,
    },
    preview: {
      ...DEFAULT_PREVIEW,
      activeClipId: clips[0]?.id ?? null,
    },
    ...overrides,
  };
}

describe('exportPlan pure helpers', () => {
  it('derives clean safe file stems from project names and preserves custom overrides', () => {
    expect(defaultBaseName('Fox Mechanic sample')).toBe('fox-mechanic-sample');
    expect(defaultBaseName('Hero: Knight / #2')).toBe('hero-knight-#2');
    expect(defaultBaseName('   ...   ')).toBe('sprite');
    expect(resolveBaseName(null, 'Fox Mechanic sample')).toBe('fox-mechanic-sample');
    expect(resolveBaseName('My Hero', 'Fox Mechanic sample')).toBe('My Hero');
    expect(resolveBaseName('  bad/name:here  ', 'Fox Mechanic sample')).toBe('bad-name-here');
    expect(resolveBaseName('   ', 'Fox Mechanic sample')).toBe('sprite');
  });

  it('clamps requested sheet columns to valid positive integers', () => {
    expect(clampExportColumns(4)).toBe(4);
    expect(clampExportColumns(0)).toBe(1);
    expect(clampExportColumns(-5)).toBe(1);
    expect(clampExportColumns(999)).toBe(64);
    expect(clampExportColumns(Number.NaN)).toBe(4);
  });

  it('prefers a multi-frame clip by default when the active preview clip has only one frame', () => {
    const jump = makeClip('c-jump', 'jump', 1, 12, false);
    const idle = makeClip('c-idle', 'idle', 4, 8, true);
    const walk = makeClip('c-walk', 'walk', 4, 12, true);

    expect(resolveSelectedClip([jump, idle, walk], null, 'c-jump')?.id).toBe('c-idle');
    expect(resolveSelectedClip([idle, walk, jump], null, 'c-walk')?.id).toBe('c-walk');
    // An explicit user choice is always respected, even for a 1-frame clip.
    expect(resolveSelectedClip([idle, walk, jump], 'c-jump', 'c-walk')?.id).toBe('c-jump');
    // Falls back cleanly when only single-frame clips exist.
    expect(resolveSelectedClip([jump], null, 'c-jump')?.id).toBe('c-jump');
  });

  it('builds consistent sheet, TexturePacker, Aseprite, ZIP, GIF, and APNG requests from ordered clips', () => {
    const idle = makeClip('c-idle', 'idle', 4, 8, true, 64);
    const walk = makeClip('c-walk', 'walk', 6, 12, true, 64);
    const state = makeProjectState([idle, walk], { name: 'Red Fox' });

    const plan = buildExportPlan(state, { customBaseName: 'hero-fox', columns: 4, selectedClipId: 'c-walk' });
    expect(plan.ready).toBe(true);
    expect(plan.issue).toBeNull();
    expect(plan.baseName).toBe('hero-fox');
    expect(plan.requestedColumns).toBe(4);
    expect(plan.layout).toMatchObject({
      columns: 4,
      rows: 3,
      cellW: 64,
      cellH: 64,
      width: 256,
      height: 192,
    });
    expect(plan.emptyCells).toBe(2);
    expect(plan.layout?.clips).toEqual([
      { name: 'idle', fps: 8, loop: true, from: 0, to: 3 },
      { name: 'walk', fps: 12, loop: true, from: 4, to: 9 },
    ]);
    expect(plan.metaImage).toBe('hero-fox.png');
    expect(plan.filenames).toEqual({
      sheet: 'hero-fox.png',
      texturepacker: 'hero-fox.json',
      aseprite: 'hero-fox-aseprite.json',
      zip: 'hero-fox-frames.zip',
      gif: 'hero-fox-walk.gif',
      apng: 'hero-fox-walk.png',
      godot: 'hero-fox-godot.zip',
    });
    expect(plan.selectedTiming).toEqual({
      fps: 12,
      loop: true,
      asepriteDurationMs: 83,
      gifDelayCs: 8,
      gifDelayMs: 80,
      apngDelay: { num: 1, den: 12 },
    });

    const sheetReq = buildExportRequest('sheet', plan);
    const tpReq = buildExportRequest('texturepacker', plan);
    const aseReq = buildExportRequest('aseprite', plan);
    const zipReq = buildExportRequest('zip', plan);
    const gifReq = buildExportRequest('gif', plan);
    const apngReq = buildExportRequest('apng', plan);
    const godotReq = buildExportRequest('godot', plan);

    expect(sheetReq).toMatchObject({ kind: 'sheet', baseName: 'hero-fox', columns: 4 });
    expect(tpReq).toMatchObject({ kind: 'texturepacker', baseName: 'hero-fox', columns: 4 });
    expect(aseReq).toMatchObject({ kind: 'aseprite', baseName: 'hero-fox', columns: 4 });
    expect(zipReq).toMatchObject({ kind: 'zip', baseName: 'hero-fox' });
    if (sheetReq.kind === 'sheet') expect(sheetReq.clips.map((c) => c.name)).toEqual(['idle', 'walk']);
    if (gifReq.kind === 'gif') expect(gifReq.clip.name).toBe('walk');
    if (apngReq.kind === 'apng') expect(apngReq.clip.name).toBe('walk');
    expect(godotReq).toMatchObject({ kind: 'godot', baseName: 'hero-fox', columns: 4 });
  });

  it('reports mixed cell dimensions as a non-crashing issue instead of throwing', () => {
    const a = makeClip('c-a', 'idle', 2, 8, true, 32);
    const b = makeClip('c-b', 'walk', 2, 12, true, 48);
    const state = makeProjectState([a, b]);

    const plan = buildExportPlan(state, { customBaseName: null, columns: 4, selectedClipId: null });
    expect(plan.ready).toBe(false);
    expect(plan.layout).toBeNull();
    expect(plan.issue).toMatch(/same size/i);
  });
});
