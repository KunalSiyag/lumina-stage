import { create } from 'zustand';
import {
  BYOK_STORAGE_KEY,
  clearByokKey,
  getKeySource,
  readByokKey,
  saveByokKey,
  type KeySource,
} from '../../shared/gemini';

interface KeyState {
  /** Whether a pasted key exists. The key itself is only ever read from localStorage at the moment it is needed. */
  present: boolean;
  /** Dev server only: the local proxy holds a server-side key and no pasted key exists. */
  devProxy: boolean;
  refresh: () => Promise<void>;
  save: (key: string) => void;
  clear: () => void;
}

export const useKeyStore = create<KeyState>((set, get) => ({
  present: readByokKey() !== null,
  devProxy: false,
  async refresh() {
    const present = readByokKey() !== null;
    set({ present });
    const source = present ? 'byok' : await getKeySource();
    set({ present: readByokKey() !== null, devProxy: source === 'dev-proxy' });
  },
  save(key) {
    saveByokKey(key);
    set({ present: readByokKey() !== null, devProxy: false });
  },
  clear() {
    clearByokKey();
    set({ present: false });
    void get().refresh();
  },
}));

/** Live view for `window.__studio.key`: reports where a call would get its key, never the key. */
export function keySnapshot(): { present: boolean; source: KeySource } {
  const present = readByokKey() !== null;
  if (present) return { present, source: 'byok' };
  return { present: false, source: useKeyStore.getState().devProxy ? 'dev-proxy' : 'none' };
}

export function watchKeyStorage(): () => void {
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === BYOK_STORAGE_KEY) void useKeyStore.getState().refresh();
  };
  window.addEventListener('storage', onStorage);
  return () => window.removeEventListener('storage', onStorage);
}
