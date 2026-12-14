import crypto from 'node:crypto';
import { vi } from 'vitest';
import { stubDemoFetch } from '../../../fixtures/pipeline-worker';

export const GOOGLE = 'https://generativelanguage.googleapis.com/v1beta/interactions';
export const SENTINEL = 'contract-invalid-sentinel-key';

/** A 2D context that accepts putImageData, so RgbaCanvas renders under jsdom. */
export function stubCanvas(): void {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ putImageData: vi.fn() } as unknown as CanvasRenderingContext2D);
  if (typeof ImageData === 'undefined') {
    vi.stubGlobal(
      'ImageData',
      class {
        constructor(
          readonly data: Uint8ClampedArray,
          readonly width: number,
          readonly height: number,
        ) {}
      },
    );
  }
}

export interface GoogleCall {
  url: string;
  init: RequestInit;
}

/** Serves demo files like the keyless stub and sends Google calls to `google`, which fails loudly by default. */
export function stubFetch(google: (init: RequestInit) => Promise<Response> = () => Promise.reject(new Error('Google must not be called'))) {
  const { fetchMock: demo, urls } = stubDemoFetch();
  const serveDemo = demo.getMockImplementation()!;
  const googleCalls: GoogleCall[] = [];
  const fetchMock = vi.fn((input: string | URL | Request, init?: RequestInit) => {
    if (String(input) === GOOGLE) {
      googleCalls.push({ url: String(input), init: init ?? {} });
      return google(init ?? {});
    }
    return serveDemo(input);
  });
  vi.stubGlobal('fetch', fetchMock);
  return { fetchMock, googleCalls, urls };
}

export function sha256(image: { data: Uint8ClampedArray }): string {
  return crypto.createHash('sha256').update(image.data).digest('hex');
}

export function interaction(data: string) {
  return { id: 'v1_ok', status: 'completed', steps: [{ type: 'model_output', content: [{ type: 'image', data, mime_type: 'image/png' }] }] };
}
