import { afterEach, describe, expect, it, vi } from 'vitest';

// The stage client is plain JS (allowJs is off), so the import is untyped.
// @ts-expect-error TS7016: no declaration file for the legacy stage module
const { generateCinemaSet } = (await import('../../../src/gemini.js')) as {
  generateCinemaSet: (opts: {
    prompt: string;
    apiKey: string;
    useProxy: boolean;
  }) => Promise<unknown>;
};

const DIRECT_URL = 'https://generativelanguage.googleapis.com/v1beta/interactions';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function stubFetch(impl: (url: string, init: RequestInit) => Promise<Response>) {
  const spy = vi.fn(impl);
  vi.stubGlobal('fetch', spy);
  return spy;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('stage gemini client', () => {
  it('sends only content-type and x-goog-api-key on direct browser calls', async () => {
    const fetchSpy = stubFetch(async () => jsonResponse(400, [{ error: { code: 400, message: 'nope' } }]));
    await expect(generateCinemaSet({ prompt: 'a room', apiKey: ' sentinel-key ', useProxy: false })).rejects.toThrow();

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0]!;
    expect(url).toBe(DIRECT_URL);
    const names = Object.keys(init.headers as Record<string, string>).map((n) => n.toLowerCase());
    expect(names.sort()).toEqual(['content-type', 'x-goog-api-key']);
    expect((init.headers as Record<string, string>)['x-goog-api-key']).toBe('sentinel-key');
  });

  it('does not add a revision header on the dev-proxy path either', async () => {
    const fetchSpy = stubFetch(async () => jsonResponse(502, { error: 'upstream down' }));
    await expect(generateCinemaSet({ prompt: 'a room', apiKey: '', useProxy: true })).rejects.toThrow('upstream down');

    const [url, init] = fetchSpy.mock.calls[0]!;
    expect(url).toBe('/api/gemini-interactions');
    const names = Object.keys(init.headers as Record<string, string>).map((n) => n.toLowerCase());
    expect(names).toEqual(['content-type']);
  });

  it('reads the message of the object-shaped quota error', async () => {
    stubFetch(async () =>
      jsonResponse(429, { error: { message: 'Quota exceeded: limit: 0 on Free Tier', code: 'too_many_requests' } }),
    );
    await expect(generateCinemaSet({ prompt: 'a room', apiKey: 'k', useProxy: false })).rejects.toThrow(
      'Gemini 429: Quota exceeded: limit: 0 on Free Tier',
    );
  });

  it('reads the message of the array-shaped invalid-key error', async () => {
    stubFetch(async () =>
      jsonResponse(400, [
        { error: { code: 400, status: 'INVALID_ARGUMENT', message: 'API key not valid. Please pass a valid API key.' } },
      ]),
    );
    await expect(generateCinemaSet({ prompt: 'a room', apiKey: 'k', useProxy: false })).rejects.toThrow(
      'Gemini 400: API key not valid. Please pass a valid API key.',
    );
  });

  it('falls back to the raw body when the error has no readable message', async () => {
    stubFetch(async () => new Response('<html>Bad gateway</html>', { status: 502 }));
    await expect(generateCinemaSet({ prompt: 'a room', apiKey: 'k', useProxy: false })).rejects.toThrow(
      'Gemini 502: <html>Bad gateway</html>',
    );
  });

  it('aborts after 300 s with a timeout message and never retries', async () => {
    const controller = new AbortController();
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal);
    const fetchSpy = stubFetch(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal!.addEventListener('abort', () => reject(init.signal!.reason));
        }),
    );

    const run = generateCinemaSet({ prompt: 'a room', apiKey: 'k', useProxy: false });
    const settled = expect(run).rejects.toThrow('timed out after 300 s');
    controller.abort(new DOMException('The operation timed out.', 'TimeoutError'));
    await settled;

    expect(timeoutSpy).toHaveBeenCalledWith(300_000);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});
