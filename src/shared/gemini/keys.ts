import { DEV_STATUS_URL, type GeminiKeySource } from './types';

export const BYOK_STORAGE_KEY = 'lumina.geminiKey';

export type KeySource = GeminiKeySource | 'none';

export type Credential = { source: 'byok'; key: string } | { source: 'dev-proxy' };

function storage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/** Reads the pasted key from localStorage on every call; the key is never held in module state. */
export function readByokKey(): string | null {
  try {
    const key = storage()?.getItem(BYOK_STORAGE_KEY)?.trim();
    return key ? key : null;
  } catch {
    return null;
  }
}

export function saveByokKey(key: string): void {
  const trimmed = key.trim();
  if (trimmed === '') {
    clearByokKey();
    return;
  }
  storage()?.setItem(BYOK_STORAGE_KEY, trimmed);
}

export function clearByokKey(): void {
  storage()?.removeItem(BYOK_STORAGE_KEY);
}

/** Dev server only: asks the local middleware whether it holds a server-side key. */
async function devProxyHasServerKey(): Promise<boolean> {
  if (!import.meta.env.DEV) return false;
  try {
    const response = await globalThis.fetch(DEV_STATUS_URL);
    if (!response.ok) return false;
    const status: unknown = await response.json();
    return typeof status === 'object' && status !== null && (status as { hasServerKey?: unknown }).hasServerKey === true;
  } catch {
    return false;
  }
}

/**
 * Order: a pasted key (direct call to Google), then the dev proxy when the dev server has a key,
 * otherwise `null`. Production builds never probe `/api/*`.
 */
export async function resolveCredential(): Promise<Credential | null> {
  const key = readByokKey();
  if (key) return { source: 'byok', key };
  if (await devProxyHasServerKey()) return { source: 'dev-proxy' };
  return null;
}

/** Where a generation would get its key from, without exposing the key itself. */
export async function getKeySource(): Promise<KeySource> {
  return (await resolveCredential())?.source ?? 'none';
}
