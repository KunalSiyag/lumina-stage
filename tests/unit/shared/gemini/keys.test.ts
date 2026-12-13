import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BYOK_STORAGE_KEY,
  clearByokKey,
  getKeySource,
  readByokKey,
  resolveCredential,
  saveByokKey,
} from '../../../../src/shared/gemini/keys';
import { SENTINEL_KEY, jsonResponse, memoryStorage } from './helpers';

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('BYOK key storage', () => {
  it('uses the documented localStorage key and trims the pasted value', () => {
    saveByokKey(`  ${SENTINEL_KEY}  `);
    expect(localStorage.getItem('lumina.geminiKey')).toBe(SENTINEL_KEY);
    expect(BYOK_STORAGE_KEY).toBe('lumina.geminiKey');
    expect(readByokKey()).toBe(SENTINEL_KEY);
  });

  it('reads the current value on every call instead of caching it', () => {
    saveByokKey('first');
    expect(readByokKey()).toBe('first');
    localStorage.setItem(BYOK_STORAGE_KEY, 'second');
    expect(readByokKey()).toBe('second');
    clearByokKey();
    expect(readByokKey()).toBeNull();
  });

  it('treats a blank value as no key and saving blank clears it', () => {
    localStorage.setItem(BYOK_STORAGE_KEY, '   ');
    expect(readByokKey()).toBeNull();
    saveByokKey('real');
    saveByokKey('  ');
    expect(localStorage.getItem(BYOK_STORAGE_KEY)).toBeNull();
  });

  it('survives a missing or throwing localStorage', () => {
    vi.stubGlobal('localStorage', undefined);
    expect(readByokKey()).toBeNull();
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new DOMException('denied', 'SecurityError');
      },
    });
    expect(readByokKey()).toBeNull();
  });
});

describe('resolveCredential', () => {
  it('prefers the pasted key and never probes the dev proxy', async () => {
    saveByokKey(SENTINEL_KEY);
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    expect(await resolveCredential()).toEqual({ source: 'byok', key: SENTINEL_KEY });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('uses the dev proxy only when the dev server reports a server key', async () => {
    const fetchSpy = vi.fn<(url: string) => Promise<Response>>(async () =>
      jsonResponse(200, { hasServerKey: true, model: 'm' }),
    );
    vi.stubGlobal('fetch', fetchSpy);
    expect(await resolveCredential()).toEqual({ source: 'dev-proxy' });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0]?.[0]).toBe('/api/gemini-status');
  });

  it.each([
    ['reports no key', async () => jsonResponse(200, { hasServerKey: false })],
    ['answers with a truthy non-boolean', async () => jsonResponse(200, { hasServerKey: 'yes' })],
    ['answers 404', async () => new Response('missing', { status: 404 })],
    ['answers with HTML', async () => new Response('<html></html>', { status: 200 })],
    [
      'is unreachable',
      async (): Promise<Response> => {
        throw new TypeError('Failed to fetch');
      },
    ],
  ])('returns null when the dev proxy %s', async (_name, respond) => {
    vi.stubGlobal('fetch', vi.fn(respond));
    expect(await resolveCredential()).toBeNull();
  });

  it('never probes /api/* in a production build, even with no key', async () => {
    vi.stubEnv('DEV', false);
    const fetchSpy = vi.fn(async () => jsonResponse(200, { hasServerKey: true }));
    vi.stubGlobal('fetch', fetchSpy);
    expect(await resolveCredential()).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('reports only the source of the key, never the key', async () => {
    saveByokKey(SENTINEL_KEY);
    expect(await getKeySource()).toBe('byok');
    clearByokKey();
    vi.stubEnv('DEV', false);
    expect(await getKeySource()).toBe('none');
  });
});
