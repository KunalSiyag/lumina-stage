import { create } from 'zustand';
import { StoreError, listLedger, summarizeLedger, type LedgerEntry, type LedgerTotals } from '../../shared/store';
import { studioDatabaseExists } from '../library/dbProbe';
import { messageOf } from './failure';

export type LedgerLoadStatus = 'idle' | 'loading' | 'ready' | 'error';

interface LedgerStoreState {
  status: LedgerLoadStatus;
  entries: LedgerEntry[];
  error: string | null;
  refresh: () => Promise<LedgerEntry[]>;
  reset: () => void;
}

let inFlightRefresh: Promise<LedgerEntry[]> | null = null;

/**
 * UI projection of the persisted IndexedDB `ledger` store.
 * Reads lazily via `studioDatabaseExists()` so opening a page never creates IndexedDB prematurely.
 */
export const useLedgerStore = create<LedgerStoreState>((set) => ({
  status: 'idle',
  entries: [],
  error: null,
  refresh() {
    if (inFlightRefresh) return inFlightRefresh;
    set((state) => ({ status: state.status === 'ready' ? 'ready' : 'loading', error: null }));
    const task = (async () => {
      try {
        if (!(await studioDatabaseExists())) {
          set({ status: 'ready', entries: [], error: null });
          return [];
        }
        const entries = await listLedger();
        set({ status: 'ready', entries, error: null });
        return entries;
      } catch (error) {
        if (error instanceof StoreError && error.kind === 'unavailable') {
          set({ status: 'ready', entries: [], error: null });
          return [];
        }
        set({ status: 'error', error: messageOf(error) });
        return [];
      } finally {
        inFlightRefresh = null;
      }
    })();
    inFlightRefresh = task;
    return task;
  },
  reset() {
    inFlightRefresh = null;
    set({ status: 'idle', entries: [], error: null });
  },
}));

export interface PersistedLedgerSnapshot {
  status: LedgerLoadStatus;
  error: string | null;
  projectEntries: LedgerEntry[];
  projectTotals: LedgerTotals;
  allEntries: LedgerEntry[];
  allTotals: LedgerTotals;
}

export function persistedLedgerSnapshot(projectId: string): PersistedLedgerSnapshot {
  const { status, entries, error } = useLedgerStore.getState();
  const projectEntries = entries.filter((entry) => entry.projectId === projectId);
  return {
    status,
    error,
    projectEntries: projectEntries.map((entry) => ({ ...entry })),
    projectTotals: summarizeLedger(projectEntries),
    allEntries: entries.map((entry) => ({ ...entry })),
    allTotals: summarizeLedger(entries),
  };
}
