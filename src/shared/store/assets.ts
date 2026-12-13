import { getStudioDb } from './db';
import { toStoreError } from './errors';
import type { AssetKind, AssetRecord } from './types';

export async function getAsset(id: string): Promise<AssetRecord | undefined> {
  const db = await getStudioDb();
  return db.get('assets', id).catch((error: unknown) => {
    throw toStoreError(error);
  });
}

/** Missing ids are simply absent from the map. */
export async function getAssets(ids: Iterable<string>): Promise<Map<string, AssetRecord>> {
  const db = await getStudioDb();
  const found = new Map<string, AssetRecord>();
  const tx = db.transaction('assets', 'readonly');
  try {
    await Promise.all(
      [...new Set(ids)].map(async (id) => {
        const record = await tx.store.get(id);
        if (record) found.set(id, record);
      }),
    );
    await tx.done;
  } catch (error) {
    throw toStoreError(error);
  }
  return found;
}

export async function listAssets(projectId: string, kind?: AssetKind): Promise<AssetRecord[]> {
  const db = await getStudioDb();
  const all = await db.getAllFromIndex('assets', 'byProject', projectId).catch((error: unknown) => {
    throw toStoreError(error);
  });
  const records = kind === undefined ? all : all.filter((record) => record.kind === kind);
  return records.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
}
