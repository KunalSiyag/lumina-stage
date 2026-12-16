import crypto from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { RgbaImage } from '../../../../src/shared/image/rgba';
import { alignClips } from '../../../../src/shared/pipeline/align';
import { alphaStats } from '../../../../src/shared/pipeline/alpha';
import { decodeDepthMap, splitDepthBands, type DepthBandsResult, type DepthMap } from '../../../../src/shared/pipeline/depth';
import { cutout, type CutoutResult } from '../../../../src/shared/pipeline/chroma';
import { buildCycle, buildPhotoCycles, type CycleResult, type PhotoCyclesResult } from '../../../../src/shared/pipeline/cycles';
import { detectGrid, pixelizeCharacter, type PixelizeResult } from '../../../../src/shared/pipeline/pixelize';
import { convertNanoBananaNormal, flipNormalGreen, inflateNormalMap } from '../../../../src/shared/pipeline/normals';
import { sliceFrames, sliceStrip } from '../../../../src/shared/pipeline/slice';
import { buildAsymmetricSprite } from '../../../fixtures/normals/builders';
import { handleRequest } from '../../../../src/shared/pipeline/workers/handlers';
import type { WorkerRequest, WorkerResponse } from '../../../../src/shared/pipeline/workers/protocol';
import { createWorkerClient, type WorkerLike } from '../../../../src/shared/pipeline/workers/client';
import { blank, fillRect, pngBytes, setPixel } from '../../../fixtures/synthetic';

const INK = [200, 60, 40, 255] as const;

function strip(): RgbaImage {
  const image = blank(200, 60);
  fillRect(image, 10, 10, 30, 40, INK);
  fillRect(image, 80, 6, 40, 44, INK);
  fillRect(image, 150, 12, 30, 38, INK);
  return image;
}

/** An opaque photo: painted key background, subject block and an antialiated left edge (chroma path). */
function photoSubject(): RgbaImage {
  const image = blank(40, 30);
  fillRect(image, 0, 0, 40, 30, [8, 162, 24, 255]);
  fillRect(image, 10, 8, 20, 14, [200, 60, 40, 255]);
  for (let y = 8; y <= 21; y += 1) setPixel(image, 10, y, [104, 111, 32, 255]);
  return image;
}

/** Fake-pixel frames on an exact 4-px lattice: the pixel pass's detectable case. */
function latticeFrames(): RgbaImage[] {
  const colours = [
    [255, 0, 77],
    [255, 163, 0],
    [0, 228, 54],
    [41, 173, 255],
    [126, 37, 83],
    [255, 241, 232],
    [29, 43, 83],
  ] as const;
  const frame = (phase: number): RgbaImage => {
    const image = blank(32, 32);
    for (let ny = 0; ny < 8; ny += 1) {
      for (let nx = 0; nx < 8; nx += 1) {
        const [r, g, b] = colours[(5 * nx + 3 * ny + phase) % 7]!;
        fillRect(image, nx * 4, ny * 4, 4, 4, [r, g, b, 255]);
      }
    }
    return image;
  };
  return [frame(0), frame(3), frame(5)];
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

  it('convertNormals, inflateNormals and flipNormalGreen match direct calls, hash raw RGBA, and transfer buffers', async () => {
    const sprite = buildAsymmetricSprite();
    const rawNormal = blank(sprite.width, sprite.height);
    fillRect(rawNormal, 0, 0, sprite.width, sprite.height, [0, 255, 128, 255]);

    const convRes = await handleRequest({
      id: 15,
      op: 'convertNormals',
      payload: { rawNormal, sprite, options: { flipGreen: false } },
    });
    expect(convRes.response.ok).toBe(true);
    if (!convRes.response.ok) return;
    const conv = convRes.response.result as { image: RgbaImage; hash: string };
    const directConv = convertNanoBananaNormal(rawNormal, sprite);
    expect(Buffer.from(conv.image.data).equals(Buffer.from(directConv.data))).toBe(true);
    expect(conv.hash).toBe(crypto.createHash('sha256').update(Buffer.from(directConv.data)).digest('hex'));
    expect(convRes.transfer).toEqual([conv.image.data.buffer]);

    const infRes = await handleRequest({
      id: 16,
      op: 'inflateNormals',
      payload: { sprite },
    });
    expect(infRes.response.ok).toBe(true);
    if (!infRes.response.ok) return;
    const inf = infRes.response.result as { image: RgbaImage; hash: string };
    const directInf = inflateNormalMap(sprite);
    expect(Buffer.from(inf.image.data).equals(Buffer.from(directInf.data))).toBe(true);
    expect(inf.hash).toBe(crypto.createHash('sha256').update(Buffer.from(directInf.data)).digest('hex'));
    expect(infRes.transfer).toEqual([inf.image.data.buffer]);

    const flipRes = await handleRequest({
      id: 17,
      op: 'flipNormalGreen',
      payload: { normalMap: inf.image },
    });
    expect(flipRes.response.ok).toBe(true);
    if (!flipRes.response.ok) return;
    const flipped = flipRes.response.result as { image: RgbaImage; hash: string };
    const directFlip = flipNormalGreen(directInf);
    expect(Buffer.from(flipped.image.data).equals(Buffer.from(directFlip.data))).toBe(true);
    expect(flipped.hash).toBe(crypto.createHash('sha256').update(Buffer.from(directFlip.data)).digest('hex'));
    expect(flipRes.transfer).toEqual([flipped.image.data.buffer]);

    const badSize = await handleRequest({
      id: 18,
      op: 'convertNormals',
      payload: { rawNormal: blank(4, 4), sprite },
    });
    expect(badSize.response).toMatchObject({ id: 18, ok: false, error: { name: 'RangeError' } });
    expect(badSize.transfer).toEqual([]);
  });

  it('decodeDepth and splitDepthBands match the direct calls and move their buffers', async () => {
    const color = blank(16, 8);
    fillRect(color, 0, 0, 8, 8, [200, 40, 40, 255]);
    fillRect(color, 8, 0, 8, 8, [40, 40, 220, 255]);
    const depthImage = blank(16, 8);
    fillRect(depthImage, 0, 0, 8, 8, [10, 10, 10, 255]);
    fillRect(depthImage, 8, 0, 8, 8, [240, 240, 240, 255]);
    const scale = { mode: 'gray8' as const, zMin: 0, zMax: 2 };

    const decoded = await handleRequest({ id: 30, op: 'decodeDepth', payload: { image: depthImage, ...scale } });
    expect(decoded.response.ok).toBe(true);
    if (!decoded.response.ok) return;
    const map = decoded.response.result as DepthMap;
    const directMap = decodeDepthMap(depthImage, scale);
    expect(map.values).toBeInstanceOf(Float32Array);
    expect([...map.values]).toEqual([...directMap.values]);
    expect([map.min, map.max, map.mode]).toEqual([directMap.min, directMap.max, directMap.mode]);
    expect(decoded.transfer).toEqual([map.values.buffer]);

    const options = { bands: 2, feather: 2 };
    const split = await handleRequest({ id: 31, op: 'splitDepthBands', payload: { color, depth: map, options } });
    expect(split.response.ok).toBe(true);
    if (!split.response.ok) return;
    const result = split.response.result as DepthBandsResult;
    const direct = splitDepthBands(color, directMap, options);
    expect(result.bands).toBe(2);
    expect(result.feather).toBe(2);
    expect(result.layers.map((l) => [l.index, l.coverage, l.zNear, l.zFar])).toEqual(
      direct.layers.map((l) => [l.index, l.coverage, l.zNear, l.zFar]),
    );
    result.layers.forEach((layer, b) => {
      expect([...layer.image.data]).toEqual([...direct.layers[b]!.image.data]);
    });
    expect(split.transfer).toEqual(result.layers.map((l) => l.image.data.buffer));

    const bad = await handleRequest({
      id: 32,
      op: 'decodeDepth',
      payload: { image: { width: 4, height: 4, data: new Uint8ClampedArray(10) }, mode: 'rgb24', zMin: 0, zMax: 1 },
    });
    expect(bad.response).toMatchObject({ id: 32, ok: false, error: { name: 'RangeError' } });
    expect(bad.transfer).toEqual([]);
  });

  it('cutout, buildCycle and buildPhotoCycles match the direct calls and move their buffers', async () => {
    const image = photoSubject();
    const directCut = cutout(image);

    const cut = await handleRequest({ id: 40, op: 'cutout', payload: { image } });
    expect(cut.response.ok).toBe(true);
    if (!cut.response.ok) return;
    const gotCut = cut.response.result as CutoutResult;
    expect(gotCut).toMatchObject({
      path: directCut.path,
      key: directCut.key,
      removed: directCut.removed,
      unmixedEdges: directCut.unmixedEdges,
    });
    expect([...gotCut.image.data]).toEqual([...directCut.image.data]);
    expect(cut.transfer).toEqual([gotCut.image.data.buffer]);

    const directWalk = buildCycle(directCut.image, 'walk');
    const cyc = await handleRequest({ id: 41, op: 'buildCycle', payload: { image: gotCut.image, kind: 'walk' } });
    expect(cyc.response.ok).toBe(true);
    if (!cyc.response.ok) return;
    const gotCyc = cyc.response.result as CycleResult;
    expect(gotCyc.frameCount).toBe(8);
    expect(gotCyc.cell).toEqual(directWalk.cell);
    expect(gotCyc.frames.map((f) => [...f.data])).toEqual(directWalk.frames.map((f) => [...f.data]));
    expect(cyc.transfer).toEqual(gotCyc.frames.map((f) => f.data.buffer));

    const directBoth = buildPhotoCycles(directCut.image);
    const both = await handleRequest({ id: 42, op: 'buildPhotoCycles', payload: { image: gotCut.image } });
    expect(both.response.ok).toBe(true);
    if (!both.response.ok) return;
    const gotBoth = both.response.result as PhotoCyclesResult;
    expect(gotBoth.idle.frameCount).toBe(6);
    expect(gotBoth.walk.frameCount).toBe(8);
    expect(gotBoth.idle.cell).toEqual(directBoth.idle.cell);
    expect(gotBoth.idle.frames.map((f) => [...f.data])).toEqual(directBoth.idle.frames.map((f) => [...f.data]));
    expect(gotBoth.walk.frames.map((f) => [...f.data])).toEqual(directBoth.walk.frames.map((f) => [...f.data]));
    expect(both.transfer).toEqual([...gotBoth.idle.frames, ...gotBoth.walk.frames].map((f) => f.data.buffer));

    const bad = await handleRequest({ id: 43, op: 'buildCycle', payload: { image: blank(8, 8), kind: 'idle' } });
    expect(bad.response).toMatchObject({ id: 43, ok: false, error: { name: 'RangeError' } });
    expect(bad.transfer).toEqual([]);
  });

  it('detectGrid and pixelize match the direct calls and move their buffers', async () => {
    const frames = latticeFrames();
    const directDetect = detectGrid(frames);
    expect(directDetect).toMatchObject({ x: 4, y: 4, reliable: true, frameCount: 3 });

    const det = await handleRequest({ id: 50, op: 'detectGrid', payload: { frames } });
    expect(det.response).toEqual({ id: 50, ok: true, result: directDetect });
    expect(det.transfer).toEqual([]);

    const options = { grid: 4, palette: 'pico-8' as const, dither: 'bayer4' as const };
    const direct = pixelizeCharacter(frames, options);
    const px = await handleRequest({ id: 51, op: 'pixelize', payload: { frames, options } });
    expect(px.response.ok).toBe(true);
    if (!px.response.ok) return;
    const got = px.response.result as PixelizeResult;
    expect(got).toMatchObject({
      grid: { x: 4, y: 4 },
      gridSource: 'manual',
      paletteSource: 'fixed',
      paletteName: 'PICO-8',
      dither: 'bayer4',
    });
    expect(got.palette).toEqual(direct.palette);
    expect(got.frames.map((f) => [f.width, f.height])).toEqual(direct.frames.map((f) => [f.width, f.height]));
    expect(got.frames.map((f) => [...f.data])).toEqual(direct.frames.map((f) => [...f.data]));
    expect(px.transfer).toEqual(got.frames.map((f) => f.data.buffer));

    const bad = await handleRequest({ id: 52, op: 'pixelize', payload: { frames: [], options } });
    expect(bad.response).toMatchObject({ id: 52, ok: false, error: { name: 'RangeError' } });
    expect(bad.transfer).toEqual([]);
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

  it('runs convertNormals, inflateNormals and flipNormalGreen across structured clones with buffer transfer', async () => {
    const client = createWorkerClient(() => new CloningWorker());
    const sprite = buildAsymmetricSprite();
    const raw = blank(sprite.width, sprite.height);
    fillRect(raw, 0, 0, sprite.width, sprite.height, [255, 128, 128, 255]);

    const expectedConv = convertNanoBananaNormal(raw, sprite, { flipGreen: true });
    const expectedInf = inflateNormalMap(sprite);
    const expectedFlip = flipNormalGreen(expectedInf);

    const rawCopy: RgbaImage = { width: raw.width, height: raw.height, data: new Uint8ClampedArray(raw.data) };
    const spriteCopy1: RgbaImage = { width: sprite.width, height: sprite.height, data: new Uint8ClampedArray(sprite.data) };
    const conv = await client.call(
      'convertNormals',
      { rawNormal: rawCopy, sprite: spriteCopy1, options: { flipGreen: true } },
      [rawCopy.data.buffer as ArrayBuffer, spriteCopy1.data.buffer as ArrayBuffer],
    );
    expect(rawCopy.data.byteLength).toBe(0);
    expect(spriteCopy1.data.byteLength).toBe(0);
    expect(Buffer.from(conv.image.data).equals(Buffer.from(expectedConv.data))).toBe(true);

    const spriteCopy2: RgbaImage = { width: sprite.width, height: sprite.height, data: new Uint8ClampedArray(sprite.data) };
    const inf = await client.call('inflateNormals', { sprite: spriteCopy2 }, [spriteCopy2.data.buffer as ArrayBuffer]);
    expect(spriteCopy2.data.byteLength).toBe(0);
    expect(Buffer.from(inf.image.data).equals(Buffer.from(expectedInf.data))).toBe(true);

    const flp = await client.call('flipNormalGreen', { normalMap: inf.image }, [inf.image.data.buffer as ArrayBuffer]);
    expect(inf.image.data.byteLength).toBe(0);
    expect(Buffer.from(flp.image.data).equals(Buffer.from(expectedFlip.data))).toBe(true);
    client.terminate();
  });

  it('runs decodeDepth and splitDepthBands across structured clones with buffer transfer', async () => {
    const client = createWorkerClient(() => new CloningWorker());
    const color = blank(12, 6);
    fillRect(color, 0, 0, 6, 6, [200, 40, 40, 255]);
    fillRect(color, 6, 0, 6, 6, [40, 40, 220, 255]);
    const depthImage = blank(12, 6);
    fillRect(depthImage, 0, 0, 6, 6, [0, 0, 0, 255]);
    fillRect(depthImage, 6, 0, 6, 6, [255, 255, 255, 255]);
    const depthCopy: RgbaImage = { width: depthImage.width, height: depthImage.height, data: new Uint8ClampedArray(depthImage.data) };

    const map = await client.call('decodeDepth', { image: depthCopy, mode: 'gray8', zMin: 0, zMax: 1 }, [depthCopy.data.buffer as ArrayBuffer]);
    expect(depthCopy.data.byteLength).toBe(0);
    const directMap = decodeDepthMap(depthImage, { mode: 'gray8', zMin: 0, zMax: 1 });
    expect(map.values).toBeInstanceOf(Float32Array);
    expect([...map.values]).toEqual([...directMap.values]);

    const result = await client.call('splitDepthBands', { color, depth: map, options: { bands: 2, feather: 2 } });
    const direct = splitDepthBands(color, directMap, { bands: 2, feather: 2 });
    expect(result.layers.map((l) => [...l.image.data])).toEqual(direct.layers.map((l) => [...l.image.data]));
    expect(result.layers.map((l) => l.coverage)).toEqual([0.5, 0.5]);
    client.terminate();
  });

  it('runs cutout and buildPhotoCycles across structured clones with buffer transfer', async () => {
    const client = createWorkerClient(() => new CloningWorker());
    const source = photoSubject();
    const sourceCopy: RgbaImage = { width: source.width, height: source.height, data: new Uint8ClampedArray(source.data) };

    const cut = await client.call('cutout', { image: sourceCopy }, [sourceCopy.data.buffer as ArrayBuffer]);
    expect(sourceCopy.data.byteLength).toBe(0);
    const direct = cutout(source);
    expect(cut.path).toBe('chroma');
    expect(cut.key).toEqual([8, 162, 24]);
    expect(Buffer.from(cut.image.data).equals(Buffer.from(direct.image.data))).toBe(true);

    const cycles = await client.call('buildPhotoCycles', { image: cut.image }, [cut.image.data.buffer as ArrayBuffer]);
    expect(cut.image.data.byteLength).toBe(0);
    const directCycles = buildPhotoCycles(direct.image);
    expect(cycles.idle.frames.map((f) => [...f.data])).toEqual(directCycles.idle.frames.map((f) => [...f.data]));
    expect(cycles.walk.frames.map((f) => [...f.data])).toEqual(directCycles.walk.frames.map((f) => [...f.data]));
    expect(cycles.idle.frames.every((f) => f.width === cycles.cell.w && f.height === cycles.cell.h)).toBe(true);
    client.terminate();
  });

  it('runs detectGrid and pixelize across structured clones with buffer transfer', async () => {
    const client = createWorkerClient(() => new CloningWorker());
    const source = latticeFrames();
    const copies = source.map((f) => ({ width: f.width, height: f.height, data: new Uint8ClampedArray(f.data) }));

    const detection = await client.call('detectGrid', { frames: copies });
    expect(detection).toEqual(detectGrid(source));
    expect(detection.reliable).toBe(true);

    const px = await client.call('pixelize', { frames: copies }, copies.map((f) => f.data.buffer as ArrayBuffer));
    expect(copies.every((f) => f.data.byteLength === 0)).toBe(true);
    const direct = pixelizeCharacter(source);
    expect(px.grid).toEqual(direct.grid);
    expect(px.palette).toEqual(direct.palette);
    expect(px.frames.map((f) => [...f.data])).toEqual(direct.frames.map((f) => [...f.data]));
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
