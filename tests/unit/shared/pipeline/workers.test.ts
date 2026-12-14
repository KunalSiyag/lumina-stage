import crypto from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { RgbaImage } from '../../../../src/shared/image/rgba';
import { alignClips } from '../../../../src/shared/pipeline/align';
import { alphaStats } from '../../../../src/shared/pipeline/alpha';
import { sliceFrames, sliceStrip } from '../../../../src/shared/pipeline/slice';
import { handleRequest } from '../../../../src/shared/pipeline/workers/handlers';
import type { WorkerRequest, WorkerResponse } from '../../../../src/shared/pipeline/workers/protocol';
import { createWorkerClient, type WorkerLike } from '../../../../src/shared/pipeline/workers/client';
import { blank, fillRect, pngBytes } from '../../../fixtures/synthetic';

const INK = [200, 60, 40, 255] as const;

function strip(): RgbaImage {
  const image = blank(200, 60);
  fillRect(image, 10, 10, 30, 40, INK);
  fillRect(image, 80, 6, 40, 44, INK);
  fillRect(image, 150, 12, 30, 38, INK);
  return image;
}

describe('worker message handlers (the pure core of every worker)', () => {
  it('decode returns native RGBA and its raw hash', async () => {
    const image = strip();
    const bytes = pngBytes(image);
    const { response } = await handleRequest({ id: 1, op: 'decode', payload: { bytes } });
    expect(response.ok).toBe(true);
    if (!response.ok) return;
    const result = response.result as { image: RgbaImage; hash: string };
    expect(Buffer.from(result.image.data).equals(Buffer.from(image.data))).toBe(true);
    expect(result.hash).toBe(crypto.createHash('sha256').update(Buffer.from(image.data)).digest('hex'));
  });

  it('slice and sliceFrames match the direct calls, and frames are handed back by transfer', async () => {
    const image = strip();
    const direct = sliceStrip(image, { requested: 3 });
    const sliced = await handleRequest({ id: 2, op: 'slice', payload: { image, options: { requested: 3 } } });
    expect(sliced.response).toEqual({ id: 2, ok: true, result: direct });

    const framed = await handleRequest({ id: 3, op: 'sliceFrames', payload: { image, options: { requested: 3 } } });
    expect(framed.response.ok).toBe(true);
    const expected = sliceFrames(image, { requested: 3 });
    const got = (framed.response as Extract<WorkerResponse, { ok: true }>).result as typeof expected;
    expect(got.result).toEqual(expected.result);
    expect(got.frames.map((f) => [...f.data])).toEqual(expected.frames.map((f) => [...f.data]));
    expect(framed.transfer).toEqual(got.frames.map((f) => f.data.buffer));
  });

  it('extractFrames crops manual boxes in the order given', async () => {
    const image = strip();
    const boxes = [{ x: 150, y: 12, w: 30, h: 38 }, { x: 10, y: 10, w: 30, h: 40 }];
    const { response } = await handleRequest({ id: 4, op: 'extractFrames', payload: { image, boxes } });
    const frames = (response as Extract<WorkerResponse, { ok: true }>).result as RgbaImage[];
    expect(frames.map((f) => [f.width, f.height])).toEqual([[30, 38], [30, 40]]);
  });

  it('alignClips matches the direct call', async () => {
    const frames = [strip(), strip()];
    const options = { anchorHeight: 80 };
    const { response } = await handleRequest({ id: 5, op: 'alignClips', payload: { clips: [frames], options } });
    const got = (response as Extract<WorkerResponse, { ok: true }>).result as ReturnType<typeof alignClips>;
    const want = alignClips([frames], options);
    expect(got[0]!.cell).toEqual(want[0]!.cell);
    expect(got[0]!.frames.map((f) => [...f.image.data])).toEqual(want[0]!.frames.map((f) => [...f.image.data]));
  });

  it('bounds returns the visible box (alpha 16 or more) or null for an empty image', async () => {
    const image = strip();
    const { response, transfer } = await handleRequest({ id: 8, op: 'bounds', payload: { image } });
    expect(response).toEqual({ id: 8, ok: true, result: { x: 10, y: 6, w: 170, h: 44 } });
    expect(transfer).toEqual([]);
    const empty = await handleRequest({ id: 9, op: 'bounds', payload: { image: blank(8, 8) } });
    expect(empty.response).toEqual({ id: 9, ok: true, result: null });
  });

  it('alphaStats answers with the same census as the direct call and transfers nothing', async () => {
    const image = strip();
    const { response, transfer } = await handleRequest({ id: 10, op: 'alphaStats', payload: { image } });
    expect(response).toEqual({ id: 10, ok: true, result: alphaStats(image) });
    expect(transfer).toEqual([]);
    expect(alphaStats(image)).toMatchObject({ opaque: 30 * 40 + 40 * 44 + 30 * 38, bounds: { x: 10, y: 6, w: 170, h: 44 } });
  });

  it('buildCellMask, applyCellPatch, localCellEdit and alignSingleFrame run cleanly through the worker handlers', async () => {
    const image = strip();
    const box = { x: 80, y: 6, w: 40, h: 44 };
    const maskRes = await handleRequest({ id: 11, op: 'buildCellMask', payload: { width: image.width, height: image.height, box } });
    expect(maskRes.response.ok).toBe(true);
    if (!maskRes.response.ok) return;
    const built = maskRes.response.result as {
      mask: RgbaImage;
      pngBytes: Uint8Array;
      hash: string;
      inspection: { isBinary: boolean; isExactRectangle: boolean; whiteBounds: typeof box };
    };
    expect(built.inspection).toMatchObject({ isBinary: true, isExactRectangle: true, whiteBounds: box });
    expect(built.pngBytes.length).toBeGreaterThan(20);
    expect(maskRes.transfer).toHaveLength(2);

    const editRes = await handleRequest({ id: 12, op: 'localCellEdit', payload: { strip: image, box, op: { kind: 'shift', dx: 2, dy: 0 } } });
    expect(editRes.response.ok).toBe(true);
    if (!editRes.response.ok) return;
    const edited = editRes.response.result as { strip: RgbaImage; hash: string; cellFrame: RgbaImage; cellHash: string };
    expect(edited.cellFrame.width).toBe(box.w);
    expect(edited.cellFrame.height).toBe(box.h);
    expect(editRes.transfer).toHaveLength(2);

    const patch = blank(box.w, box.h);
    fillRect(patch, 2, 2, 10, 10, [10, 200, 90, 255]);
    const patchRes = await handleRequest({ id: 13, op: 'applyCellPatch', payload: { strip: image, patch, box } });
    expect(patchRes.response.ok).toBe(true);
    expect(patchRes.transfer).toHaveLength(2);

    const singleAlign = await handleRequest({
      id: 14,
      op: 'alignSingleFrame',
      payload: { frame: edited.cellFrame, scale: 1, cell: { w: 64, h: 64 } },
    });
    expect(singleAlign.response.ok).toBe(true);
    expect(singleAlign.transfer).toHaveLength(1);
  });

  it('turns a thrown error into a failed response instead of throwing', async () => {
    const bad = await handleRequest({ id: 6, op: 'extractFrames', payload: { image: strip(), boxes: [{ x: 190, y: 0, w: 50, h: 5 }] } });
    expect(bad.response).toMatchObject({ id: 6, ok: false, error: { name: 'RangeError' } });
    expect(bad.transfer).toEqual([]);
    const unknown = await handleRequest({ id: 7, op: 'nope', payload: null } as unknown as WorkerRequest);
    expect(unknown.response).toMatchObject({ id: 7, ok: false });
  });
});

/** A stand-in for a Worker that runs the real handlers asynchronously, like a worker thread would. */
class FakeWorker implements WorkerLike {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  terminated = false;
  transfers: Transferable[][] = [];
  delayFor: (request: WorkerRequest) => number = () => 0;

  postMessage(message: unknown, options?: { transfer?: Transferable[] }): void {
    const request = message as WorkerRequest;
    this.transfers.push(options?.transfer ?? []);
    void handleRequest(request).then(({ response, transfer }) => {
      setTimeout(() => {
        if (!this.terminated) this.onmessage?.({ data: response, ports: [], transfer } as unknown as MessageEvent);
      }, this.delayFor(request));
    });
  }

  terminate(): void {
    this.terminated = true;
  }
}

/** Like FakeWorker, but every message crosses a structured clone with its transfer list, as it does for a real Worker. */
class CloningWorker extends FakeWorker {
  override postMessage(message: unknown, options?: { transfer?: Transferable[] }): void {
    const transfer = options?.transfer ?? [];
    const request = structuredClone(message, { transfer }) as WorkerRequest;
    this.transfers.push(transfer);
    void handleRequest(request).then(({ response, transfer: reply }) => {
      const delivered = structuredClone(response, { transfer: reply });
      setTimeout(() => {
        if (!this.terminated) this.onmessage?.({ data: delivered, ports: [] } as unknown as MessageEvent);
      }, 0);
    });
  }
}

describe('worker client', () => {
  it('creates the worker lazily, correlates concurrent calls by id and resolves out of order', async () => {
    const worker = new FakeWorker();
    const factory = vi.fn(() => worker);
    const client = createWorkerClient(factory);
    expect(factory).not.toHaveBeenCalled();
    worker.delayFor = (request) => (request.id === 1 ? 30 : 0);
    const image = strip();
    const first = client.call('slice', { image, options: { requested: 3 } });
    const second = client.call('slice', { image, options: { requested: 5 } });
    const [a, b] = await Promise.all([first, second]);
    expect(factory).toHaveBeenCalledTimes(1);
    expect(a.status).toBe('match');
    expect(b.status).toBe('mismatch');
    client.terminate();
    expect(worker.terminated).toBe(true);
  });

  it('passes the transfer list to postMessage', async () => {
    const worker = new FakeWorker();
    const client = createWorkerClient(() => worker);
    const image = strip();
    await client.call('slice', { image, options: {} }, [image.data.buffer]);
    expect(worker.transfers[0]).toEqual([image.data.buffer]);
    client.terminate();
  });

  it('carries a whole decode, slice and align run across structured clones, moving the buffers', async () => {
    const source = strip();
    const bytes = new Uint8Array(pngBytes(source)); // a Buffer may sit in Node's shared pool, which cannot be transferred
    const client = createWorkerClient(() => new CloningWorker());
    const decoded = await client.call('decode', { bytes }, [bytes.buffer as ArrayBuffer]);
    expect(bytes.byteLength).toBe(0);
    expect(Buffer.from(decoded.image.data).equals(Buffer.from(source.data))).toBe(true);

    const sliced = await client.call('sliceFrames', { image: decoded.image, options: { requested: 3 } }, [decoded.image.data.buffer as ArrayBuffer]);
    expect(decoded.image.data.byteLength).toBe(0);
    expect(sliced.result.boxes).toEqual(sliceStrip(source, { requested: 3 }).boxes);
    expect(sliced.frames).toHaveLength(3);

    const buffers = sliced.frames.map((frame) => frame.data.buffer as ArrayBuffer);
    const aligned = await client.call('alignClips', { clips: [sliced.frames], options: { anchorHeight: 80 } }, buffers);
    expect(aligned).toHaveLength(1);
    expect(aligned[0]!.frames.map((frame) => [frame.image.width, frame.image.height])).toEqual(Array(3).fill([aligned[0]!.cell.w, aligned[0]!.cell.h]));
    const direct = alignClips([sliceFrames(source, { requested: 3 }).frames], { anchorHeight: 80 });
    expect(aligned[0]!.frames.map((frame) => [...frame.image.data])).toEqual(direct[0]!.frames.map((frame) => [...frame.image.data]));
    client.terminate();
  });

  it('rejects calls that are still pending when the client is terminated', async () => {
    const worker = new FakeWorker();
    worker.delayFor = () => 50;
    const client = createWorkerClient(() => worker);
    const slow = client.call('slice', { image: strip(), options: {} });
    client.terminate();
    await expect(slow).rejects.toThrow(/terminated/);
  });

  it('rejects with the worker error and keeps working afterwards', async () => {
    const worker = new FakeWorker();
    const client = createWorkerClient(() => worker);
    await expect(client.call('extractFrames', { image: strip(), boxes: [{ x: 500, y: 0, w: 5, h: 5 }] })).rejects.toMatchObject({ name: 'RangeError' });
    await expect(client.call('slice', { image: strip(), options: {} })).resolves.toMatchObject({ found: 3 });
    client.terminate();
  });

  it('rejects every pending call when the worker itself fails, then starts a fresh worker', async () => {
    const workers: FakeWorker[] = [];
    const client = createWorkerClient(() => {
      const worker = new FakeWorker();
      workers.push(worker);
      return worker;
    });
    const slow = client.call('slice', { image: strip(), options: {} });
    workers[0]!.delayFor = () => 50;
    workers[0]!.onerror?.({ message: 'boom' } as ErrorEvent);
    await expect(slow).rejects.toThrow(/boom/);
    expect(workers[0]!.terminated).toBe(true);
    await expect(client.call('slice', { image: strip(), options: {} })).resolves.toMatchObject({ found: 3 });
    expect(workers).toHaveLength(2);
    client.terminate();
  });
});
