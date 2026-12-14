import { beforeEach, describe, expect, it } from 'vitest';
import {
  createClip,
  deleteProject,
  deleteStudioDatabase,
  getAsset,
  getAssets,
  getProject,
  getStudioDb,
  listAssets,
  listProjects,
  loadProject,
  newAssetId,
  recordLedgerEntry,
  listLedger,
  saveProject,
  StoreError,
  type AssetInput,
  type LedgerEntry,
} from '../../../../src/shared/store';
import { buildProject, bytesOf, pngBlob } from './helpers';

beforeEach(async () => {
  await deleteStudioDatabase();
});

const ledgerEntry = (projectId: string): LedgerEntry => ({
  id: `ledger-${projectId}`,
  operation: 'anchor',
  model: 'gemini-nano-banana-3',
  timestamp: 1_700_000_000_000,
  durationMs: 10,
  imageSize: '1K',
  referenceCount: 0,
  source: 'byok',
  httpStatus: 429,
  code: 'too_many_requests',
  ok: false,
  estimatedCostUsd: 0.0336,
  chargedCostUsd: 0,
  projectId,
});

async function expectRefused(promise: Promise<unknown>, kind: StoreError['kind']): Promise<void> {
  const error = await promise.then(
    () => null,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(StoreError);
  expect((error as StoreError).kind).toBe(kind);
}

async function storeCounts() {
  const db = await getStudioDb();
  return { projects: await db.count('projects'), assets: await db.count('assets') };
}

describe('saveProject / loadProject', () => {
  it('round-trips the record, every clip field, alignment, preview and settings', async () => {
    const { project, assets } = buildProject('Contract Reload Project');
    const saved = await saveProject(project, { assets, now: 1000 });
    expect(saved).toMatchObject({ id: project.id, name: 'Contract Reload Project', createdAt: 1000, updatedAt: 1000 });

    const loaded = await loadProject(project.id);
    expect(loaded).toBeDefined();
    const reopened = loaded!.project;
    expect(reopened).toMatchObject({
      id: project.id,
      name: 'Contract Reload Project',
      kind: 'sprite',
      anchorAssetId: project.anchorAssetId,
      alignment: project.alignment,
      preview: { fps: 8, loop: false, activeClipId: project.clips[0]!.id },
      settings: { note: 'kept', nested: { n: [1, 2, 3] } },
    });
    expect(reopened.clips).toEqual(project.clips);
    expect(reopened.clips[0]!.manualBoxes).toEqual([
      { x: 33, y: 1, w: 13, h: 15 },
      { x: 1, y: 0, w: 13, h: 16 },
    ]);
    expect(reopened.clips[0]!.boxes).toHaveLength(4);
    expect(reopened.clips[1]).toMatchObject({ name: 'jump', fps: 6, loop: false, stripAssetId: null });
    expect(loaded!.missingAssetIds).toEqual([]);
  });

  it('stores the thumbnail and every PNG asset byte for byte', async () => {
    const { project, assets } = buildProject();
    await saveProject(project, { assets });
    const loaded = (await loadProject(project.id))!;

    expect(loaded.project.thumbnail).toBeInstanceOf(Blob);
    expect(loaded.project.thumbnail.size).toBeGreaterThan(0);
    expect(await bytesOf(loaded.project.thumbnail)).toEqual(await bytesOf(project.thumbnail));
    expect(loaded.assets.size).toBe(assets.length);
    for (const input of assets) {
      const stored = loaded.assets.get(input.id)!;
      expect(stored).toMatchObject({ projectId: project.id, kind: input.kind, meta: input.meta });
      expect(stored.blob.type).toBe('image/png');
      expect(await bytesOf(stored.blob)).toEqual(await bytesOf(input.blob));
    }
    expect((await getAsset(assets[2]!.id))?.meta).toMatchObject({ rgbaHash: 'hash-1-0' });
  });

  it('keeps createdAt, advances updatedAt and does not duplicate the project on re-save', async () => {
    const { project, assets } = buildProject();
    await saveProject(project, { assets, now: 1000 });
    const renamed = { ...(await getProject(project.id))!, name: '  Renamed  ' };
    const second = await saveProject(renamed, { now: 5000 });
    expect(second).toMatchObject({ name: 'Renamed', createdAt: 1000, updatedAt: 5000 });
    expect((await listProjects()).map((item) => item.name)).toEqual(['Renamed']);
    expect((await storeCounts()).assets).toBe(assets.length);
  });

  it('lists projects newest first with clip and frame counts and a real thumbnail', async () => {
    const first = buildProject('First', 1);
    const second = buildProject('Second', 2);
    await saveProject(first.project, { assets: first.assets, now: 100 });
    await saveProject(second.project, { assets: second.assets, now: 200 });
    const items = await listProjects();
    expect(items.map((item) => item.name)).toEqual(['Second', 'First']);
    expect(items[0]).toMatchObject({ kind: 'sprite', clipCount: 2, frameCount: 5, updatedAt: 200 });
    expect(items[0]!.thumbnail.size).toBeGreaterThan(0);
    expect(await bytesOf(items[1]!.thumbnail)).toEqual(await bytesOf(first.project.thumbnail));
  });

  it('returns undefined for an unknown id and reports a damaged project honestly', async () => {
    expect(await loadProject('proj-missing')).toBeUndefined();
    const { project, assets } = buildProject();
    await saveProject(project, { assets });
    const db = await getStudioDb();
    await db.delete('assets', project.clips[0]!.frameAssetIds[1]!);
    const loaded = (await loadProject(project.id))!;
    expect(loaded.missingAssetIds).toEqual([project.clips[0]!.frameAssetIds[1]]);
  });

  it('reads assets by id and by kind', async () => {
    const { project, assets, frames } = buildProject();
    await saveProject(project, { assets });
    expect((await listAssets(project.id, 'frame')).map((asset) => asset.id).sort()).toEqual(
      frames.map((frame) => frame.id).sort(),
    );
    expect(await listAssets(project.id, 'sheet')).toEqual([]);
    const some = await getAssets([frames[0]!.id, 'asset-missing', frames[0]!.id]);
    expect([...some.keys()]).toEqual([frames[0]!.id]);
  });
});

describe('integrity', () => {
  it('writes nothing when a referenced asset is missing', async () => {
    const { project, assets } = buildProject();
    const withoutFrame = assets.filter((asset) => asset.id !== project.clips[1]!.frameAssetIds[0]);
    await expectRefused(saveProject(project, { assets: withoutFrame }), 'missing_asset');
    expect(await storeCounts()).toEqual({ projects: 0, assets: 0 });
  });

  it('refuses an asset id that already belongs to another project', async () => {
    const a = buildProject('A', 1);
    const b = buildProject('B', 2);
    await saveProject(a.project, { assets: a.assets });
    const stolen: AssetInput = { ...b.anchor, id: a.anchor.id };
    await expectRefused(saveProject(b.project, { assets: [stolen, ...b.assets.slice(1)] }), 'invalid');
    expect((await getAsset(a.anchor.id))?.projectId).toBe(a.project.id);
    expect(await getProject(b.project.id)).toBeUndefined();
  });

  it('refuses non-PNG, empty and malformed assets before touching the database', async () => {
    const { project, assets } = buildProject();
    const png = assets[0]!;
    const badInputs: AssetInput[] = [
      { ...png, blob: new Blob([new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9])], { type: 'image/png' }) },
      { ...png, blob: new Blob([await png.blob.arrayBuffer()], { type: 'image/jpeg' }) },
      { ...png, blob: new Blob([], { type: 'image/png' }) },
      { ...png, meta: { w: 0, h: 10 } },
      { ...png, id: '' },
    ];
    for (const bad of badInputs) {
      await expectRefused(saveProject(project, { assets: [bad, ...assets.slice(1)] }), 'invalid');
    }
    await expectRefused(saveProject(project, { assets: [png, png] }), 'invalid');
    expect(await storeCounts()).toEqual({ projects: 0, assets: 0 });
  });

  it.each([
    ['a blank name', (p: ReturnType<typeof buildProject>['project']) => ({ ...p, name: '   ' })],
    ['an empty thumbnail', (p: ReturnType<typeof buildProject>['project']) => ({ ...p, thumbnail: new Blob([]) })],
    ['duplicate clip ids', (p: ReturnType<typeof buildProject>['project']) => ({ ...p, clips: [p.clips[0]!, { ...p.clips[1]!, id: p.clips[0]!.id }] })],
    ['a zero-size box', (p: ReturnType<typeof buildProject>['project']) => ({ ...p, clips: [{ ...p.clips[0]!, boxes: [{ x: 0, y: 0, w: 0, h: 4 }] }] })],
    ['a fractional manual box', (p: ReturnType<typeof buildProject>['project']) => ({ ...p, clips: [{ ...p.clips[0]!, manualBoxes: [{ x: 0.5, y: 0, w: 4, h: 4 }] }] })],
    ['a pivot outside the cell', (p: ReturnType<typeof buildProject>['project']) => ({ ...p, alignment: { ...p.alignment, pivot: { x: 1.5, y: 1 } } })],
    ['a non-positive fps', (p: ReturnType<typeof buildProject>['project']) => ({ ...p, preview: { ...p.preview, fps: 0 } })],
    ['an unknown active clip', (p: ReturnType<typeof buildProject>['project']) => ({ ...p, preview: { ...p.preview, activeClipId: 'clip-nope' } })],
    ['a fractional cell', (p: ReturnType<typeof buildProject>['project']) => ({ ...p, alignment: { ...p.alignment, cell: { w: 48.5, h: 64 } } })],
  ])('refuses a project with %s', async (_label, mutate) => {
    const { project, assets } = buildProject();
    await expectRefused(saveProject(mutate(project), { assets }), 'invalid');
    expect(await storeCounts()).toEqual({ projects: 0, assets: 0 });
  });

  it('accepts a project with no clips, no anchor and an unaligned cell', async () => {
    const { project } = buildProject();
    const empty = { ...project, anchorAssetId: null, clips: [], preview: { ...project.preview, activeClipId: null }, alignment: { ...project.alignment, cell: null } };
    await saveProject(empty);
    expect((await getProject(project.id))?.alignment.cell).toBeNull();
  });

  it('refuses invalid stripAssetIds', async () => {
    const { project, assets } = buildProject();
    await expectRefused(saveProject({ ...project, stripAssetIds: [''] }, { assets }), 'invalid');
    expect(await storeCounts()).toEqual({ projects: 0, assets: 0 });
  });
});

describe('prune', () => {
  it('preserves unclipped stripAssetIds on prune and drops them once removed', async () => {
    const { project, assets } = buildProject();
    const extraStrip: AssetInput = { id: newAssetId(), kind: 'strip', blob: pngBlob(64, 16, 99), meta: { w: 64, h: 16 } };
    const withUnclipped = { ...project, stripAssetIds: [project.clips[0]!.stripAssetId!, extraStrip.id] };

    await saveProject(withUnclipped, { assets: [...assets, extraStrip], prune: true });
    expect(await getAsset(extraStrip.id)).toBeDefined();

    const withoutExtra = { ...withUnclipped, stripAssetIds: [project.clips[0]!.stripAssetId!] };
    await saveProject(withoutExtra, { prune: true });
    expect(await getAsset(extraStrip.id)).toBeUndefined();
  });

  it('drops replaced anchor, strip and frame assets only when asked, never other kinds', async () => {
    const { project, assets } = buildProject();
    const sheet: AssetInput = { id: newAssetId(), kind: 'sheet', blob: pngBlob(8, 8, 3), meta: { w: 8, h: 8 } };
    await saveProject(project, { assets: [...assets, sheet] });

    const replacement: AssetInput = { id: newAssetId(), kind: 'frame', blob: pngBlob(32, 48, 77), meta: { w: 32, h: 48 } };
    const dropped = project.clips[0]!.frameAssetIds[3]!;
    const updated = {
      ...project,
      clips: [{ ...project.clips[0]!, frameAssetIds: [...project.clips[0]!.frameAssetIds.slice(0, 3), replacement.id] }, project.clips[1]!],
    };

    await saveProject(updated, { assets: [replacement] });
    expect(await getAsset(dropped)).toBeDefined();

    await saveProject(updated, { prune: true });
    expect(await getAsset(dropped)).toBeUndefined();
    expect(await getAsset(replacement.id)).toBeDefined();
    expect(await getAsset(sheet.id)).toBeDefined();
    expect((await listAssets(project.id)).length).toBe(assets.length + 1);
  });
});

describe('deleteProject', () => {
  it('removes only the selected project, its assets and its active pointer, and keeps the ledger', async () => {
    const keep = buildProject('Contract Hub Project', 1);
    const doomed = buildProject('Disposable', 2);
    await saveProject(keep.project, { assets: keep.assets, now: 100 });
    await saveProject(doomed.project, { assets: doomed.assets, makeActive: true, now: 200 });
    await recordLedgerEntry(ledgerEntry(doomed.project.id));
    const keptBefore = await bytesOf((await getAsset(keep.frames[0]!.id))!.blob);

    const result = await deleteProject(doomed.project.id);
    expect(result).toEqual({ deleted: true, assets: doomed.assets.length });
    expect(await getProject(doomed.project.id)).toBeUndefined();
    expect(await listAssets(doomed.project.id)).toEqual([]);

    expect((await listProjects()).map((item) => item.name)).toEqual(['Contract Hub Project']);
    const kept = (await loadProject(keep.project.id))!;
    expect(kept.assets.size).toBe(keep.assets.length);
    expect(await bytesOf(kept.assets.get(keep.frames[0]!.id)!.blob)).toEqual(keptBefore);

    const db = await getStudioDb();
    expect(await db.get('keyval', 'activeProjectId')).toBeUndefined();
    expect(await listLedger({ projectId: doomed.project.id })).toHaveLength(1);
  });

  it('leaves the active pointer alone when another project is deleted, and tolerates an unknown id', async () => {
    const a = buildProject('A', 1);
    const b = buildProject('B', 2);
    await saveProject(a.project, { assets: a.assets, makeActive: true });
    await saveProject(b.project, { assets: b.assets });
    expect(await deleteProject(b.project.id)).toMatchObject({ deleted: true });
    expect(await (await getStudioDb()).get('keyval', 'activeProjectId')).toBe(a.project.id);
    expect(await deleteProject('proj-never-existed')).toEqual({ deleted: false, assets: 0 });
  });
});

describe('clip factory', () => {
  it('gives each clip a fresh id and safe defaults', () => {
    const one = createClip({ name: 'idle' });
    const two = createClip({ name: 'walk', requestedCount: 8 });
    expect(one.id).not.toBe(two.id);
    expect(one).toMatchObject({ stripAssetId: null, boxes: [], manualBoxes: null, frameAssetIds: [], fps: 12, loop: true });
    expect(two.requestedCount).toBe(8);
  });
});
