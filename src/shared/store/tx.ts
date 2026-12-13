import type { IDBPTransaction, StoreNames } from 'idb';
import { getStudioDb, type StudioDB } from './db';
import { toStoreError } from './errors';

/**
 * Runs `work` in one transaction. A throw (or a failed commit) aborts everything the work wrote and
 * surfaces as a `StoreError`. `work` may only await IndexedDB requests: any other await lets the
 * transaction auto-commit early.
 */
export async function runTransaction<
  Names extends ArrayLike<StoreNames<StudioDB>>,
  Mode extends IDBTransactionMode,
  Result,
>(
  names: Names,
  mode: Mode,
  work: (tx: IDBPTransaction<StudioDB, Names, Mode>) => Promise<Result>,
): Promise<Result> {
  const db = await getStudioDb();
  const tx = db.transaction(names, mode);
  try {
    const result = await work(tx);
    await tx.done;
    return result;
  } catch (error) {
    try {
      tx.abort();
    } catch {
      // The transaction already finished or aborted by itself.
    }
    await tx.done.catch(() => undefined);
    throw toStoreError(error);
  }
}
