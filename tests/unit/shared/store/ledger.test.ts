import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildAnchorRequest,
  GeminiError,
  generate,
  setLedgerHook,
} from '../../../../src/shared/gemini';
import {
  deleteStudioDatabase,
  getStudioDb,
  installLedgerStore,
  listLedger,
  recordLedgerEntry,
  summarizeLedger,
  type LedgerEntry,
} from '../../../../src/shared/store';
import {
  OBJECT_SHAPED_429,
  SENTINEL_KEY,
  jsonResponse,
  memoryStorage,
  successBody,
} from '../gemini/helpers';
import './helpers';

function entry(id: string, patch: Partial<LedgerEntry> = {}): LedgerEntry {
  return {
    id,
    operation: 'strip',
    model: 'gemini-nano-banana-3',
    timestamp: 1_700_000_000_000,
    durationMs: 120,
    imageSize: '2K',
    referenceCount: 2,
    source: 'byok',
    httpStatus: 429,
    code: 'too_many_requests',
    ok: false,
    estimatedCostUsd: 0.054,
    chargedCostUsd: 0,
    ...patch,
  };
}

beforeEach(async () => {
  vi.stubEnv('DEV', false);
  await deleteStudioDatabase();
});

afterEach(() => {
  setLedgerHook(null);
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('ledger store', () => {
  it('lists entries oldest first, optionally for one project, and keeps one row per id', async () => {
    await recordLedgerEntry(entry('b', { timestamp: 20, projectId: 'p1' }));
    await recordLedgerEntry(entry('a', { timestamp: 10, projectId: 'p2' }));
    await recordLedgerEntry(entry('c', { timestamp: 30 }));
    await recordLedgerEntry(entry('b', { timestamp: 20, projectId: 'p1' }));

    expect((await listLedger()).map((row) => row.id)).toEqual(['a', 'b', 'c']);
    expect((await listLedger({ projectId: 'p1' })).map((row) => row.id)).toEqual(['b']);
    expect(await listLedger({ projectId: 'p-none' })).toEqual([]);
  });

  it('keeps every field of the shared LedgerEntry', async () => {
    const full = entry('full', { ok: true, httpStatus: 200, code: null, chargedCostUsd: 0.0336, thinkingTokens: 812, projectId: 'p1' });
    await recordLedgerEntry(full);
    expect(await listLedger()).toEqual([full]);
  });

  it('totals calls and costs', () => {
    const totals = summarizeLedger([
      entry('1'),
      entry('2', { ok: true, chargedCostUsd: 0.0504, estimatedCostUsd: 0.0504 }),
      entry('3'),
    ]);
    expect(totals.calls).toBe(3);
    expect(totals.succeeded).toBe(1);
    expect(totals.failed).toBe(2);
    expect(totals.chargedCostUsd).toBeCloseTo(0.0504);
    expect(totals.estimatedCostUsd).toBeCloseTo(0.054 + 0.0504 + 0.054);
    expect(summarizeLedger([])).toEqual({ calls: 0, succeeded: 0, failed: 0, estimatedCostUsd: 0, chargedCostUsd: 0 });
  });
});

describe('installLedgerStore with the shared Gemini client', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', memoryStorage({ 'lumina.geminiKey': SENTINEL_KEY }));
  });

  it('persists a quota failure exactly once, charged zero, linked to the project', async () => {
    const fetchMock = vi.fn(() => Promise.resolve(jsonResponse(429, OBJECT_SHAPED_429)));
    vi.stubGlobal('fetch', fetchMock);
    installLedgerStore();

    await expect(generate(buildAnchorRequest({ prompt: 'a fox' }), { projectId: 'proj-1' })).rejects.toBeInstanceOf(GeminiError);

    const rows = await listLedger();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      operation: 'anchor',
      model: 'gemini-nano-banana-3',
      httpStatus: 429,
      code: 'too_many_requests',
      ok: false,
      chargedCostUsd: 0,
      projectId: 'proj-1',
    });
    expect(typeof rows[0]!.timestamp).toBe('number');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('persists a success with its charge, and later calls add rows rather than overwrite', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(jsonResponse(200, successBody(1)))));
    installLedgerStore();
    const first = await generate(buildAnchorRequest({ prompt: 'a fox' }));
    await generate(buildAnchorRequest({ prompt: 'a fox again' }));

    const rows = await listLedger();
    expect(rows).toHaveLength(2);
    expect(rows.find((row) => row.id === first.ledger.id)).toEqual(first.ledger);
    expect(first.ledger.chargedCostUsd).toBeGreaterThan(0);
  });

  it('adds nothing for a missing key, which never reaches the network', async () => {
    vi.stubGlobal('localStorage', memoryStorage());
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    installLedgerStore();
    await expect(generate(buildAnchorRequest({ prompt: 'a fox' }))).rejects.toMatchObject({ kind: 'missing_key' });
    expect(await listLedger()).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('installing twice and detaching behave', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(jsonResponse(429, OBJECT_SHAPED_429))));
    installLedgerStore();
    const detach = installLedgerStore();
    await expect(generate(buildAnchorRequest({ prompt: 'one' }))).rejects.toBeInstanceOf(GeminiError);
    expect(await listLedger()).toHaveLength(1);
    detach();
    await expect(generate(buildAnchorRequest({ prompt: 'two' }))).rejects.toBeInstanceOf(GeminiError);
    expect(await listLedger()).toHaveLength(1);
  });

  it('never puts the API key anywhere in IndexedDB', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(jsonResponse(429, OBJECT_SHAPED_429))));
    installLedgerStore();
    await expect(generate(buildAnchorRequest({ prompt: 'a fox' }), { projectId: 'p' })).rejects.toBeInstanceOf(GeminiError);

    const db = await getStudioDb();
    const dump = JSON.stringify(
      {
        projects: await db.getAll('projects'),
        assets: await db.getAll('assets'),
        ledger: await db.getAll('ledger'),
        keyval: await db.getAllKeys('keyval'),
      },
      (_name, value: unknown) => (value instanceof Blob ? '[blob]' : value),
    );
    expect(dump).toContain('too_many_requests');
    expect(dump).not.toContain(SENTINEL_KEY);
    expect(dump).not.toContain('AIzaSy');
  });
});
