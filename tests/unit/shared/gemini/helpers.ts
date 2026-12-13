import { vi } from 'vitest';
import type { ImageInput } from '../../../../src/shared/gemini/types';

export const SENTINEL_KEY = 'AIzaSy-test-sentinel-key-000000000000';

/** Recorded Free-Tier quota body (HTTP 429, object shape, string code). */
export const OBJECT_SHAPED_429 = {
  error: {
    message:
      'Rate limit exceeded for model gemini-nano-banana-3 (limit: 0 input tokens per minute on Free Tier). Please upgrade your tier at https://ai.dev/rate-limit.',
    code: 'too_many_requests',
  },
};

/** Recorded invalid-key body (HTTP 400, array shape, numeric code). */
export const ARRAY_SHAPED_400 = [
  {
    error: {
      code: 400,
      message: 'API key not valid. Please pass a valid API key.',
      status: 'INVALID_ARGUMENT',
      details: [
        {
          '@type': 'type.googleapis.com/google.rpc.ErrorInfo',
          reason: 'API_KEY_INVALID',
          domain: 'googleapis.com',
          metadata: { service: 'generativelanguage.googleapis.com' },
        },
        {
          '@type': 'type.googleapis.com/google.rpc.LocalizedMessage',
          locale: 'en-US',
          message: 'API key not valid. Please pass a valid API key.',
        },
      ],
    },
  },
];

export const PNG_INPUT: ImageInput = { mimeType: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUg==' };
export const MASK_INPUT: ImageInput = { mimeType: 'image/png', data: 'bWFzaw==' };

export function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

/** A completed interaction with `count` images, plus a thought step whose image must be ignored. */
export function successBody(count = 1, extra: Record<string, unknown> = {}) {
  return {
    id: 'v1_interaction',
    status: 'completed',
    object: 'interaction',
    model: 'gemini-nano-banana-3',
    steps: [
      { type: 'thought', summary: [{ type: 'image', data: 'dGhvdWdodA==', mime_type: 'image/png' }] },
      {
        type: 'model_output',
        content: Array.from({ length: count }, (_, i) => ({
          type: 'image',
          data: `aW1hZ2U${i}`,
          mime_type: 'image/png',
        })),
      },
    ],
    ...extra,
  };
}

export function textOnlyBody(text: string) {
  return {
    id: 'v1_text_only',
    status: 'completed',
    steps: [{ type: 'model_output', content: [{ type: 'text', text }] }],
  };
}

export function memoryStorage(initial: Record<string, string> = {}): Storage {
  const map = new Map(Object.entries(initial));
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key: string) => map.get(key) ?? null,
    key: (index: number) => [...map.keys()][index] ?? null,
    removeItem: (key: string) => {
      map.delete(key);
    },
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
  };
}

/**
 * Node's real `AbortSignal.timeout` ignores Vitest's fake timers, so this stand-in aborts through
 * `setTimeout` with the same TimeoutError reason a browser produces. Call it after `vi.useFakeTimers()`.
 */
export function fakeAbortSignalTimeout() {
  return vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms: number) => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new DOMException('The operation timed out.', 'TimeoutError')), ms);
    return controller.signal;
  });
}

/** A fetch that never answers and rejects with the abort reason, like a real fetch. */
export function hangingFetch() {
  return vi.fn(
    (_url: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
      }),
  );
}

export function headerNames(init: RequestInit | undefined): string[] {
  return Object.keys((init?.headers ?? {}) as Record<string, string>)
    .map((name) => name.toLowerCase())
    .sort();
}
