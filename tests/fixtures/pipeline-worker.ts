import fs from 'node:fs';
import path from 'node:path';
import { vi, type Mock } from 'vitest';
import { handleRequest } from '../../src/shared/pipeline/workers/handlers';
import { createWorkerClient, type WorkerClient, type WorkerLike } from '../../src/shared/pipeline/workers/client';
import type { WorkerRequest } from '../../src/shared/pipeline/workers/protocol';

const demoDir = path.resolve(__dirname, '../../public/demo');

/** Runs the real handlers, with every message and reply crossing a structured clone like a real Worker. */
class CloningWorker implements WorkerLike {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  terminated = false;

  postMessage(message: unknown, options?: { transfer?: Transferable[] }): void {
    const request = structuredClone(message, { transfer: options?.transfer ?? [] }) as WorkerRequest;
    void handleRequest(request).then(({ response, transfer }) => {
      const delivered = structuredClone(response, { transfer });
      setTimeout(() => {
        if (!this.terminated) this.onmessage?.({ data: delivered, ports: [] } as unknown as MessageEvent);
      }, 0);
    });
  }

  terminate(): void {
    this.terminated = true;
  }
}

export function inProcessPipelineClient(): WorkerClient {
  return createWorkerClient(() => new CloningWorker());
}

/**
 * Serves `demo/<file>` from public/demo/ and rejects every other URL, so a keyless flow that reaches for
 * anything else (Google included) fails loudly. Returns the requested URLs for assertions.
 */
export function stubDemoFetch(): { fetchMock: Mock<(input: string | URL | Request) => Promise<Response>>; urls: string[] } {
  const urls: string[] = [];
  const fetchMock = vi.fn((input: string | URL | Request): Promise<Response> => {
    const url = String(input);
    urls.push(url);
    const match = /^demo\/([a-z0-9-]+\.(?:png|json))$/.exec(url);
    if (!match) return Promise.reject(new Error(`Unexpected request in a keyless test: ${url}`));
    const file = path.join(demoDir, match[1]!);
    if (!fs.existsSync(file)) return Promise.resolve(new Response('missing', { status: 404 }));
    const type = file.endsWith('.json') ? 'application/json' : 'image/png';
    return Promise.resolve(new Response(new Uint8Array(fs.readFileSync(file)), { status: 200, headers: { 'content-type': type } }));
  });
  vi.stubGlobal('fetch', fetchMock);
  return { fetchMock, urls };
}
