import { beforeEach, describe, expect, it } from 'vitest';
import {
  StoreError,
  closeStudioDb,
  deleteKeyval,
  deleteStudioDatabase,
  getActiveProjectId,
  getKeyval,
  restoreActiveProject,
  saveProject,
  setActiveProjectId,
  setKeyval,
  getStudioDb,
} from '../../../../src/shared/store';
import { buildProject } from './helpers';

beforeEach(async () => {
  await deleteStudioDatabase();
});

describe('activeProjectId', () => {
  it('is null on a fresh database', async () => {
    expect(await getActiveProjectId()).toBeNull();
    expect(await restoreActiveProject()).toBeUndefined();
  });

  it('is restored with its project after the connection is closed (a reload)', async () => {
    const { project, assets } = buildProject('Contract Reload Project');
    await saveProject(project, { assets, makeActive: true });
    closeStudioDb();

    expect(await getActiveProjectId()).toBe(project.id);
    const restored = await restoreActiveProject();
    expect(restored?.project.id).toBe(project.id);
    expect(restored?.project.name).toBe('Contract Reload Project');
    expect(restored?.assets.size).toBe(assets.length);
  });

  it('can be switched, cleared, and refuses an unsaved project', async () => {
    const a = buildProject('A', 1);
    const b = buildProject('B', 2);
    await saveProject(a.project, { assets: a.assets });
    await saveProject(b.project, { assets: b.assets });
    await setActiveProjectId(a.project.id);
    await setActiveProjectId(b.project.id);
    expect(await getActiveProjectId()).toBe(b.project.id);
    await expect(setActiveProjectId('proj-unsaved')).rejects.toMatchObject({ kind: 'not_found' });
    expect(await getActiveProjectId()).toBe(b.project.id);
    await setActiveProjectId(null);
    expect(await getActiveProjectId()).toBeNull();
  });

  it('is not changed by a plain save', async () => {
    const a = buildProject('A', 1);
    await saveProject(a.project, { assets: a.assets });
    expect(await getActiveProjectId()).toBeNull();
  });

  it('clears a dangling pointer instead of failing', async () => {
    await setKeyval('activeProjectId', 'proj-gone');
    expect(await restoreActiveProject()).toBeUndefined();
    expect(await getActiveProjectId()).toBeNull();
  });
});

describe('keyval', () => {
  it('stores and deletes typed settings', async () => {
    await setKeyval('activeProjectId', 'proj-1');
    expect(await getKeyval('activeProjectId')).toBe('proj-1');
    await deleteKeyval('activeProjectId');
    expect(await getKeyval('activeProjectId')).toBeUndefined();
  });

  it('never accepts a credential-like name', async () => {
    const loose = setKeyval as (key: string, value: unknown) => Promise<void>;
    for (const name of ['lumina.geminiKey', 'geminiKey', 'apiKey', 'api_key', 'authToken', 'clientSecret']) {
      await expect(loose(name, 'AIzaSy-not-stored')).rejects.toBeInstanceOf(StoreError);
    }
    const db = await getStudioDb();
    expect(await db.getAllKeys('keyval')).toEqual([]);
  });
});
