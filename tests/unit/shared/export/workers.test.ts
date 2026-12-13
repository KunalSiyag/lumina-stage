import { describe, expect, it, vi } from 'vitest';
import { runExport } from '../../../../src/shared/export/files';
import { handleExportRequest } from '../../../../src/shared/export/workers/handlers';
import type { ExportWorkerRequest } from '../../../../src/shared/export/workers/protocol';
import { createWorkerClient, type WorkerLike } from '../../../../src/shared/pipeline/workers/client';
import type { ExportWorkerOps } from '../../../../src/shared/export/workers/protocol';
import { standardClips } from '../../../fixtures/sprite-fixture';

describe('export worker handlers (the pure core of the worker)', () => {
  const clips = standardClips();

  it('answers every request with the same bytes as the direct call and hands the buffer over by transfer', async () => {
    const requests: ExportWorkerRequest['payload'][] = [
      { kind: 'sheet', clips, baseName: 'hero' },
      { kind: 'texturepacker', clips, baseName: 'hero' },
      { kind: 'aseprite', clips, baseName: 'hero' },
      { kind: 'zip', clips, baseName: 'hero' },
      { kind: 'gif', clip: clips[1]!, baseName: 'hero' },
      { kind: 'apng', clip: clips[1]!, baseName: 'hero' },
    ];
    for (const [i, payload] of requests.entries()) {
      const { response, transfer } = handleExportRequest({ id: i + 1, op: 'exportFile', payload });
      expect(response.ok).toBe(true);
      if (!response.ok) continue;
      const result = response.result as { name: string; mime: string; bytes: Uint8Array };
      const direct = runExport(payload);
      expect(result.name).toBe(direct.name);
      expect(Buffer.from(result.bytes).equals(Buffer.from(direct.bytes))).toBe(true);
      expect(transfer).toEqual([result.bytes.buffer]);
    }
  });

  it('turns a failure into an error response that keeps the error name', () => {
    const { response, transfer } = handleExportRequest({ id: 9, op: 'exportFile', payload: { kind: 'sheet', clips: [], baseName: 'x' } });
    expect(response).toMatchObject({ id: 9, ok: false, error: { name: 'ExportError' } });
    expect(transfer).toEqual([]);
  });

  it('rejects an unknown operation without throwing', () => {
    const { response } = handleExportRequest({ id: 3, op: 'nope', payload: null } as unknown as ExportWorkerRequest);
    expect(response).toMatchObject({ id: 3, ok: false });
  });
});

describe('export worker client', () => {
  it('runs a call through a worker-shaped object and resolves with the file', async () => {
    const clips = standardClips();
    const fake: WorkerLike = {
      onmessage: null,
      onerror: null,
      postMessage: vi.fn((message: unknown) => {
        const { response } = handleExportRequest(message as ExportWorkerRequest);
        queueMicrotask(() => fake.onmessage?.({ data: response } as MessageEvent));
      }),
      terminate: vi.fn(),
    };
    const client = createWorkerClient<ExportWorkerOps>(() => fake);
    const file = await client.call('exportFile', { kind: 'gif', clip: clips[1]!, baseName: 'hero' });
    expect(file.name).toBe('hero-run.gif');
    expect(String.fromCharCode(...file.bytes.subarray(0, 6))).toBe('GIF89a');
    expect(fake.postMessage).toHaveBeenCalledTimes(1);
    await expect(client.call('exportFile', { kind: 'zip', clips: [], baseName: 'x' })).rejects.toMatchObject({ name: 'ExportError' });
    client.terminate();
  });
});
