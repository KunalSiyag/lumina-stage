import { setLedgerHook } from '../gemini/client';
import { getStudioDb } from './db';
import { toStoreError } from './errors';
import type { LedgerEntry, LedgerTotals } from './types';

/** Persists one generation call. The entry id is the key, so recording the same entry twice keeps one row. */
export async function recordLedgerEntry(entry: LedgerEntry): Promise<void> {
  const db = await getStudioDb();
  await db.put('ledger', entry).catch((error: unknown) => {
    throw toStoreError(error);
  });
}

/** Oldest first. Without a filter every entry is returned, including those of deleted projects. */
export async function listLedger(filter: { projectId?: string } = {}): Promise<LedgerEntry[]> {
  const db = await getStudioDb();
  const entries = await (
    filter.projectId === undefined ? db.getAll('ledger') : db.getAllFromIndex('ledger', 'byProject', filter.projectId)
  ).catch((error: unknown) => {
    throw toStoreError(error);
  });
  return entries.sort((a, b) => a.timestamp - b.timestamp || a.id.localeCompare(b.id));
}

export function summarizeLedger(entries: readonly LedgerEntry[]): LedgerTotals {
  const totals: LedgerTotals = { calls: entries.length, succeeded: 0, failed: 0, estimatedCostUsd: 0, chargedCostUsd: 0 };
  for (const entry of entries) {
    if (entry.ok) totals.succeeded += 1;
    else totals.failed += 1;
    totals.estimatedCostUsd += entry.estimatedCostUsd;
    totals.chargedCostUsd += entry.chargedCostUsd;
  }
  return totals;
}

/** Routes every Gemini ledger entry into IndexedDB. Call once from the app entry point; returns a detach function. */
export function installLedgerStore(): () => void {
  setLedgerHook(recordLedgerEntry);
  return () => setLedgerHook(null);
}
