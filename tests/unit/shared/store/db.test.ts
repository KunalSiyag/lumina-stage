import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DB_NAME,
  DB_VERSION,
  StoreError,
  closeStudioDb,
  deleteStudioDatabase,
  getStudioDb,
  setKeyval,
} from '../../../../src/shared/store';
import './helpers';

beforeEach(async () => {
  await deleteStudioDatabase();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('studio database', () => {
  it('creates lumina-studio with the four stores and their indexes', async () => {
    const db = await getStudioDb();
    expect(DB_NAME).toBe('lumina-studio');
    expect(db.name).toBe('lumina-studio');
    expect(db.version).toBe(DB_VERSION);
    expect([...db.objectStoreNames].sort()).toEqual(['assets', 'keyval', 'ledger', 'projects']);
    const tx = db.transaction(['projects', 'assets', 'ledger'], 'readonly');
    expect([...tx.objectStore('projects').indexNames]).toEqual(['byUpdated']);
    expect([...tx.objectStore('assets').indexNames]).toEqual(['byProject']);
    expect([...tx.objectStore('ledger').indexNames]).toEqual(['byProject']);
    await tx.done;
  });

  it('keeps data across a close and reopen', async () => {
    await setKeyval('activeProjectId', 'proj-kept');
    closeStudioDb();
    const db = await getStudioDb();
    expect(await db.get('keyval', 'activeProjectId')).toBe('proj-kept');
  });

  it('reports `unavailable` when the browser has no IndexedDB', async () => {
    vi.stubGlobal('indexedDB', undefined);
    await expect(getStudioDb()).rejects.toMatchObject({ name: 'StoreError', kind: 'unavailable' });
    await expect(getStudioDb()).rejects.toBeInstanceOf(StoreError);
  });
});
