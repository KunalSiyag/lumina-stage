import { deleteDB, openDB, type DBSchema, type IDBPDatabase } from 'idb';
import { StoreError, toStoreError } from './errors';
import type { AssetRecord, LedgerEntry, Project } from './types';

export const DB_NAME = 'lumina-studio';
export const DB_VERSION = 1;

export interface StudioDB extends DBSchema {
  projects: {
    key: string;
    value: Project;
    indexes: { byUpdated: number };
  };
  assets: {
    key: string;
    value: AssetRecord;
    indexes: { byProject: string };
  };
  ledger: {
    key: string;
    value: LedgerEntry;
    indexes: { byProject: string };
  };
  keyval: {
    key: string;
    value: unknown;
  };
}

export type StudioDatabase = IDBPDatabase<StudioDB>;

let opened: Promise<StudioDatabase> | null = null;

function open(): Promise<StudioDatabase> {
  return openDB<StudioDB>(DB_NAME, DB_VERSION, {
    upgrade(db) {
      db.createObjectStore('projects', { keyPath: 'id' }).createIndex('byUpdated', 'updatedAt');
      db.createObjectStore('assets', { keyPath: 'id' }).createIndex('byProject', 'projectId');
      db.createObjectStore('ledger', { keyPath: 'id' }).createIndex('byProject', 'projectId');
      db.createObjectStore('keyval');
    },
    blocking() {
      // Another tab wants to upgrade: release the connection so it can proceed.
      closeStudioDb();
    },
    terminated() {
      opened = null;
    },
  });
}

/** The shared connection; opened lazily and reopened after `closeStudioDb`. */
export function getStudioDb(): Promise<StudioDatabase> {
  if (typeof globalThis.indexedDB === 'undefined') {
    return Promise.reject(new StoreError('unavailable', 'This browser has no IndexedDB, so projects cannot be saved.'));
  }
  opened ??= open().catch((error: unknown) => {
    opened = null;
    throw toStoreError(error);
  });
  return opened;
}

export function closeStudioDb(): void {
  const pending = opened;
  opened = null;
  void pending?.then((db) => db.close()).catch(() => undefined);
}

/** Drops the whole database (projects, assets, ledger, settings). Used by tests and a future "reset" action. */
export async function deleteStudioDatabase(): Promise<void> {
  const pending = opened;
  opened = null;
  if (pending) (await pending.catch(() => null))?.close();
  await deleteDB(DB_NAME);
}
