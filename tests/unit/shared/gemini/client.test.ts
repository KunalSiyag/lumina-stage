import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GeminiRequest, LedgerEntry } from '../../../../src/shared/gemini';
import {
  ARRAY_SHAPED_400,
  OBJECT_SHAPED_429,
  PNG_INPUT,
  SENTINEL_KEY,
  fakeAbortSignalTimeout,
  hangingFetch,
  headerNames,
  jsonResponse,
  memoryStorage,
  successBody,
  textOnlyBody,
} from './helpers';

type Gemini = typeof import('../../../../src/shared/gemini');

const DIRECT_URL = 'https://generativelanguage.googleapis.com/v1beta/interactions';
const TIMEOUT_MS = 300_000;

let gemini: Gemini;
let request: GeminiRequest;
let ledger: LedgerEntry[];

async function load(): Promise<Gemini> {
  vi.resetModules();
  return import('../../../../src/shared/gemini');
}

function stubFetch(impl: (url: string | URL | Request, init?: RequestInit) => Promise<Response>) {
  const spy = vi.fn(impl);
  vi.stubGlobal('fetch', spy);
  return spy;
}

function useKey(key: string = SENTINEL_KEY) {
  localStorage.setItem('lumina.geminiKey', key);
}

/** Resolves with the thrown error, so a test can inspect it without an unhandled rejection. */
async function failure(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    return error as InstanceType<Gemini['GeminiError']>;
  }
  throw new Error('Expected the call to fail');
}

beforeEach(async () => {
  vi.stubGlobal('localStorage', memoryStorage());
  gemini = await load();
  request = gemini.buildAnchorRequest({ prompt: 'A fox in a green scarf' });
  ledger = [];
  gemini.setLedgerHook((entry) => {
    ledger.push(entry);
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('error normalization with exactly one fetch per operation', () => {
  it('normalizes the object-shaped 429 (too_many_requests) and does not retry', async () => {
    useKey();
    const fetchSpy = stubFetch(async () => jsonResponse(429, OBJECT_SHAPED_429));

    const error = await failure(gemini.generate(request));

    expect(error).toMatchObject({
      name: 'GeminiError',
      kind: 'quota',
      status: 429,
      code: 'too_many_requests',
      noPaidAccess: true,
      message: OBJECT_SHAPED_429.error.message,
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toMatchObject({ httpStatus: 429, code: 'too_many_requests', ok: false, chargedCostUsd: 0 });
  });

  it('normalizes the array-shaped invalid-key 400 and does not retry', async () => {
    useKey();
    const fetchSpy = stubFetch(async () => jsonResponse(400, ARRAY_SHAPED_400));

    const error = await failure(gemini.generate(request));

    expect(error).toMatchObject({
      kind: 'auth',
      status: 400,
      code: 'API_KEY_INVALID',
      upstreamCode: 400,
      message: 'API key not valid. Please pass a valid API key.',
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(ledger[0]).toMatchObject({ httpStatus: 400, code: 'API_KEY_INVALID', ok: false, chargedCostUsd: 0 });
  });

  it('treats a completed text-only response as an explicit no_image failure and does not retry', async () => {
    useKey();
    const fetchSpy = stubFetch(async () => jsonResponse(200, textOnlyBody('I could not draw that.')));

    const error = await failure(gemini.generate(request));

    expect(error).toMatchObject({ kind: 'no_image', status: 200, code: 'no_image' });
    expect(error.message).toContain('returned no image');
    expect(error.message).toContain('I could not draw that.');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(ledger[0]).toMatchObject({ httpStatus: 200, code: 'no_image', ok: false, chargedCostUsd: 0 });
  });

  it('reports a text-only refusal that mentions safety as a safety failure', async () => {
    useKey();
    stubFetch(async () => jsonResponse(200, textOnlyBody('This request was blocked by safety filters.')));
    expect(await failure(gemini.generate(request))).toMatchObject({ kind: 'safety' });
  });

  it('rejects a never-resolving request at 300,000 ms and does not retry', async () => {
    vi.useFakeTimers();
    const timeoutSpy = fakeAbortSignalTimeout();
    useKey();
    const fetchSpy = vi.fn(hangingFetch());
    vi.stubGlobal('fetch', fetchSpy);

    let settled = false;
    const outcome = failure(gemini.generate(request)).then((error) => {
      settled = true;
      return error;
    });

    await vi.advanceTimersByTimeAsync(TIMEOUT_MS - 1);
    expect(settled).toBe(false);
    expect(gemini.getGeminiState().inFlight).toBe(true);

    await vi.advanceTimersByTimeAsync(1);
    const error = await outcome;

    expect(timeoutSpy).toHaveBeenCalledWith(TIMEOUT_MS);
    expect(error).toMatchObject({ kind: 'timeout', code: 'timeout', status: null });
    expect(error.message).toContain('300 s');
    expect(gemini.getGeminiState().inFlight).toBe(false);

    await vi.advanceTimersByTimeAsync(TIMEOUT_MS * 2);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toMatchObject({ httpStatus: null, code: 'timeout', ok: false, chargedCostUsd: 0 });
  });

  it('reports an unreachable network as network and does not retry', async () => {
    useKey();
    const fetchSpy = stubFetch(async () => {
      throw new TypeError('Failed to fetch');
    });

    const error = await failure(gemini.generate(request));

    expect(error).toMatchObject({ kind: 'network', status: null, code: 'network' });
    expect(error.message).toContain('Failed to fetch');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(ledger[0]).toMatchObject({ httpStatus: null, code: 'network', chargedCostUsd: 0 });
  });

  it.each([500, 503])('reports HTTP %i as http and does not retry', async (status) => {
    useKey();
    const fetchSpy = stubFetch(async () => new Response('upstream broke', { status }));
    expect(await failure(gemini.generate(request))).toMatchObject({ kind: 'http', status, message: 'upstream broke' });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('reports a 200 body that is not JSON as an http failure', async () => {
    useKey();
    stubFetch(async () => new Response('<html>oops</html>', { status: 200 }));
    expect(await failure(gemini.generate(request))).toMatchObject({ kind: 'http', status: 200, code: 'invalid_response' });
  });
});

describe('request and success path', () => {
  it('posts the body to Google with only content-type and x-goog-api-key', async () => {
    useKey();
    const fetchSpy = stubFetch(async () => jsonResponse(200, successBody()));

    await gemini.generate(request);

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0]!;
    expect(url).toBe(DIRECT_URL);
    expect(init?.method).toBe('POST');
    expect(headerNames(init)).toEqual(['content-type', 'x-goog-api-key']);
    expect((init?.headers as Record<string, string>)['x-goog-api-key']).toBe(SENTINEL_KEY);
    expect(JSON.parse(String(init?.body))).toEqual(request.body);
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it('returns the model_output images in order and ignores thought images', async () => {
    useKey();
    stubFetch(async () => jsonResponse(200, successBody(2, { usage: { total_thought_tokens: 321 } })));

    const result = await gemini.generate(request, { projectId: 'p1' });

    expect(result.images.map((image) => image.data)).toEqual(['aW1hZ2U0', 'aW1hZ2U1']);
    expect(result.images[0]?.mimeType).toBe('image/png');
    expect(result.interactionId).toBe('v1_interaction');
    expect(ledger).toEqual([result.ledger]);
    expect(result.ledger).toMatchObject({
      operation: 'anchor',
      model: 'gemini-nano-banana-3',
      imageSize: '1K',
      referenceCount: 0,
      source: 'byok',
      httpStatus: 200,
      code: null,
      ok: true,
      estimatedCostUsd: 0.0336,
      chargedCostUsd: 0.0672,
      thinkingTokens: 321,
      projectId: 'p1',
    });
    expect(typeof result.ledger.timestamp).toBe('number');
    expect(result.ledger.id).toBeTruthy();
  });

  it('counts references in the estimated and charged cost', async () => {
    useKey();
    stubFetch(async () => jsonResponse(200, successBody(1)));
    const strip = gemini.buildStripRequest({ prompt: 'walk', frameCount: 4, anchor: PNG_INPUT, layoutGuide: PNG_INPUT });
    const result = await gemini.generate(strip);
    expect(result.ledger).toMatchObject({ operation: 'strip', imageSize: '2K', referenceCount: 2, chargedCostUsd: 0.0538 });
  });

  it('records a failed normal-map call once as a normal operation with nothing charged', async () => {
    useKey();
    const fetchSpy = stubFetch(async () => jsonResponse(400, ARRAY_SHAPED_400));
    const normal = gemini.buildNormalMapRequest({ source: PNG_INPUT, imageSize: '2K', multiFrame: true });

    const error = await failure(gemini.generate(normal, { projectId: 'p1' }));

    expect(error).toMatchObject({ kind: 'auth', status: 400, code: 'API_KEY_INVALID' });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toMatchObject({
      operation: 'normal',
      imageSize: '2K',
      referenceCount: 1,
      httpStatus: 400,
      code: 'API_KEY_INVALID',
      ok: false,
      estimatedCostUsd: 0.0521,
      chargedCostUsd: 0,
      projectId: 'p1',
    });
  });

  it('keeps a generated image when the ledger hook throws', async () => {
    useKey();
    stubFetch(async () => jsonResponse(200, successBody()));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    gemini.setLedgerHook(() => {
      throw new Error('disk full');
    });

    const result = await gemini.generate(request);

    expect(result.images).toHaveLength(1);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('disk full'));
  });

  it('looks up globalThis.fetch and the key at call time', async () => {
    useKey('key-one');
    const first = stubFetch(async () => jsonResponse(200, successBody()));
    await gemini.generate(request);

    useKey('key-two');
    const second = stubFetch(async () => jsonResponse(200, successBody()));
    await gemini.generate(request);

    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
    expect((first.mock.calls[0]?.[1]?.headers as Record<string, string>)['x-goog-api-key']).toBe('key-one');
    expect((second.mock.calls[0]?.[1]?.headers as Record<string, string>)['x-goog-api-key']).toBe('key-two');
  });
});

describe('key resolution and refusals that add no ledger entry', () => {
  it('fails missing_key without any network request in a production build', async () => {
    vi.stubEnv('DEV', false);
    const fetchSpy = stubFetch(async () => jsonResponse(200, successBody()));

    const error = await failure(gemini.generate(request));

    expect(error).toMatchObject({ kind: 'missing_key', code: 'missing_key' });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(ledger).toHaveLength(0);
    expect(gemini.getGeminiState()).toMatchObject({ calls: 0, inFlight: false, lastError: { kind: 'missing_key' } });
  });

  it('fails missing_key on the dev server when it holds no server key (one status probe, no generation)', async () => {
    const fetchSpy = stubFetch(async () => jsonResponse(200, { hasServerKey: false }));

    expect(await failure(gemini.generate(request))).toMatchObject({ kind: 'missing_key' });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0]?.[0]).toBe('/api/gemini-status');
    expect(ledger).toHaveLength(0);
  });

  it('uses the dev proxy without a key header when the dev server holds a key', async () => {
    const fetchSpy = stubFetch(async (url) =>
      String(url) === '/api/gemini-status'
        ? jsonResponse(200, { hasServerKey: true })
        : jsonResponse(200, successBody()),
    );

    const result = await gemini.generate(request);

    expect(fetchSpy).toHaveBeenCalledTimes(2);
    const [url, init] = fetchSpy.mock.calls[1]!;
    expect(url).toBe('/api/gemini-interactions');
    expect(headerNames(init)).toEqual(['content-type']);
    expect(result.ledger.source).toBe('dev-proxy');
  });

  it('calls Google directly and never touches /api/* in a production build with a pasted key', async () => {
    vi.stubEnv('DEV', false);
    useKey();
    const fetchSpy = stubFetch(async () => jsonResponse(200, successBody()));

    await gemini.generate(request);

    expect(fetchSpy.mock.calls.map(([url]) => String(url))).toEqual([DIRECT_URL]);
  });

  it('refuses a second call while one is in flight and adds no ledger entry for it', async () => {
    useKey();
    let release!: (response: Response) => void;
    const fetchSpy = stubFetch(() => new Promise<Response>((resolve) => (release = resolve)));

    const first = gemini.generate(request);
    const error = await failure(gemini.generate(request));

    expect(error).toMatchObject({ kind: 'busy', code: 'busy' });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(gemini.getGeminiState().inFlight).toBe(true);

    release(jsonResponse(200, successBody()));
    await first;

    expect(ledger).toHaveLength(1);
    expect(gemini.getGeminiState()).toMatchObject({ inFlight: false, calls: 1, lastError: null });
  });

  it('refuses a second call even while the first is still probing the dev proxy', async () => {
    let answerProbe!: (response: Response) => void;
    const fetchSpy = stubFetch((url) =>
      String(url) === '/api/gemini-status'
        ? new Promise<Response>((resolve) => (answerProbe = resolve))
        : Promise.resolve(jsonResponse(200, successBody())),
    );

    const first = gemini.generate(request);
    expect(await failure(gemini.generate(request))).toMatchObject({ kind: 'busy' });
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    answerProbe(jsonResponse(200, { hasServerKey: true }));
    await first;
    expect(ledger).toHaveLength(1);
  });

  it('allows a new call after the previous one failed', async () => {
    useKey();
    stubFetch(async () => jsonResponse(429, OBJECT_SHAPED_429));
    await failure(gemini.generate(request));
    stubFetch(async () => jsonResponse(200, successBody()));
    await expect(gemini.generate(request)).resolves.toMatchObject({ images: [expect.anything()] });
    expect(ledger.map((entry) => entry.ok)).toEqual([false, true]);
  });
});

describe('state snapshot and secrecy', () => {
  it('publishes in-flight, call count and last error to subscribers with stable snapshots', async () => {
    useKey();
    const seen: boolean[] = [];
    const unsubscribe = gemini.subscribeGemini(() => seen.push(gemini.getGeminiState().inFlight));
    const initial = gemini.getGeminiState();
    expect(gemini.getGeminiState()).toBe(initial);

    stubFetch(async () => jsonResponse(429, OBJECT_SHAPED_429));
    await failure(gemini.generate(request));

    expect(seen[0]).toBe(true);
    expect(seen.at(-1)).toBe(false);
    expect(gemini.getGeminiState()).toMatchObject({
      inFlight: false,
      calls: 1,
      lastError: { kind: 'quota', status: 429, code: 'too_many_requests' },
    });

    stubFetch(async () => jsonResponse(200, successBody()));
    await gemini.generate(request);
    expect(gemini.getGeminiState()).toMatchObject({ calls: 2, lastError: null });

    unsubscribe();
    const countAfterUnsubscribe = seen.length;
    stubFetch(async () => jsonResponse(200, successBody()));
    await gemini.generate(request);
    expect(seen).toHaveLength(countAfterUnsubscribe);
  });

  it('keeps the key out of error messages, the ledger and the state when upstream echoes it', async () => {
    useKey();
    stubFetch(async () =>
      jsonResponse(400, [{ error: { code: 400, status: 'INVALID_ARGUMENT', message: `Bad key ${SENTINEL_KEY}` } }]),
    );
    const error = await failure(gemini.generate(request));

    const exposed = JSON.stringify([error.message, error.upstreamMessage, ledger, gemini.getGeminiState()]);
    expect(exposed).not.toContain(SENTINEL_KEY);
    expect(error.message).toContain('[redacted]');

    stubFetch(async () => {
      throw new TypeError(`connect failed for ${SENTINEL_KEY}`);
    });
    const networkError = await failure(gemini.generate(request));
    expect(networkError.message).not.toContain(SENTINEL_KEY);
  });
});
