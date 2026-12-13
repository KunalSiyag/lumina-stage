import { decodeApng } from 'fast-png';
import UPNG from 'upng-js';
import { PNG } from 'pngjs';
import { describe, expect, it } from 'vitest';
import { apngDelay, encodeApng } from '../../../../src/shared/export/apng';
import type { RgbaImage } from '../../../../src/shared/image/rgba';
import { parseApng, type ApngInfo } from '../../../fixtures/apng-decode';
import { fixtureFrame, noiseFrame, standardClips } from '../../../fixtures/sprite-fixture';
import { blank, fillRect, setPixel } from '../../../fixtures/synthetic';
import { writeEvidence } from '../../../fixtures/evidence';

const run = (): RgbaImage[] => standardClips()[1]!.frames;

function mismatchingBytes(canvas: Uint8Array, source: RgbaImage): number {
  let wrong = 0;
  for (let i = 0; i < source.data.length; i += 1) if (canvas[i] !== source.data[i]) wrong += 1;
  return wrong;
}

function expectLossless(info: ApngInfo, frames: RgbaImage[]): void {
  expect(info.frames).toHaveLength(frames.length);
  info.frames.forEach((decoded, i) => expect(mismatchingBytes(decoded.canvas, frames[i]!), 'frame ' + i).toBe(0));
}

describe('APNG writer (VAL-EXPORT-006)', () => {
  it('round-trips the six run frames byte for byte, partial alpha and invisible colour included', () => {
    const frames = run();
    const bytes = encodeApng(frames, { fps: 12 });
    const file = writeEvidence('hero-run.png', bytes);
    const info = parseApng(bytes);
    const wrong = info.frames.map((f, i) => mismatchingBytes(f.canvas, frames[i]!));
    console.log('apng file', file, 'frames', info.frames.length, 'per-frame RGBA mismatches', wrong.join(','), 'delays', info.frames.map((f) => f.delayNum + '/' + f.delayDen).join(' '), 'plays', info.numPlays);
    expect(info.numFrames).toBe(6);
    expect(info.frames).toHaveLength(6);
    expect(wrong).toEqual([0, 0, 0, 0, 0, 0]);
  });

  it('writes each delay as exactly 1/12 second: 83 ms within one millisecond, never the GIF 80 ms', () => {
    const info = parseApng(encodeApng(run(), { fps: 12 }));
    for (const frame of info.frames) {
      expect([frame.delayNum, frame.delayDen]).toEqual([1, 12]);
      const ms = Math.round((frame.delayNum / frame.delayDen) * 1000);
      expect(Math.abs(ms - 83)).toBeLessThanOrEqual(1);
      expect(ms).not.toBe(80);
    }
  });

  it('loops forever by default and plays once when looping is off', () => {
    expect(parseApng(encodeApng(run(), { fps: 12 })).numPlays).toBe(0);
    expect(parseApng(encodeApng(run(), { fps: 12, loop: false })).numPlays).toBe(1);
  });

  it('is a well-formed PNG: IHDR first, acTL before the data, fcTL and fdAT sequence numbers in order, IEND last', () => {
    const info = parseApng(encodeApng(run(), { fps: 12 }));
    expect(info.chunkTypes[0]).toBe('IHDR');
    expect(info.chunkTypes[info.chunkTypes.length - 1]).toBe('IEND');
    expect(info.chunkTypes.indexOf('acTL')).toBeLessThan(info.chunkTypes.indexOf('IDAT'));
    expect(info.chunkTypes.filter((t) => t === 'fcTL')).toHaveLength(6);
    expect(info.chunkTypes.filter((t) => t === 'IDAT').length).toBeGreaterThan(0);
    expect(info.chunkTypes.filter((t) => t === 'fdAT')).toHaveLength(5);
    // Every fcTL and fdAT shares one counter: fcTL 0, IDAT, then (fcTL, fdAT) pairs numbered 1-2, 3-4, 5-6, ...
    expect(info.frames.map((f) => f.sequence)).toEqual([0, 1, 3, 5, 7, 9]);
    expect([info.frames[0]!.x, info.frames[0]!.y, info.frames[0]!.width, info.frames[0]!.height]).toEqual([0, 0, 64, 64]);
  });

  it('is read the same way by two more decoders, upng-js and fast-png (frames, plays, delays, pixels)', () => {
    const frames = run();
    const bytes = encodeApng(frames, { fps: 12 });

    const upng = UPNG.decode(bytes.buffer as ArrayBuffer);
    expect(upng.frames).toHaveLength(6);
    expect(upng.frames.map((f) => f.delay)).toEqual([83, 83, 83, 83, 83, 83]);
    const composed = UPNG.toRGBA8(upng);
    expect(composed).toHaveLength(6);
    composed.forEach((buffer, i) => expect(mismatchingBytes(new Uint8Array(buffer), frames[i]!), 'upng frame ' + i).toBe(0));

    const other = decodeApng(bytes);
    expect(other.numberOfFrames).toBe(6);
    expect(other.numberOfPlays).toBe(0);
    expect(other.frames.map((f) => [f.delayNumber, f.delayDenominator])).toEqual(new Array(6).fill([1, 12]));
    other.frames.forEach((frame, i) => expect(mismatchingBytes(frame.data as Uint8Array, frames[i]!), 'fast-png frame ' + i).toBe(0));
  });

  it('shows the first frame to a decoder that knows nothing about APNG', () => {
    const frames = run();
    const plain = PNG.sync.read(Buffer.from(encodeApng(frames, { fps: 12 })));
    expect([plain.width, plain.height]).toEqual([64, 64]);
    expect(Buffer.from(plain.data).equals(Buffer.from(frames[0]!.data))).toBe(true);
  });

  it('writes a one-frame clip as an APNG with one frame', () => {
    const frames = [fixtureFrame(2)];
    const info = parseApng(encodeApng(frames, { fps: 8 }));
    expect(info.numFrames).toBe(1);
    expectLossless(info, frames);
  });

  it('exact delays for other frame rates', () => {
    expect(apngDelay(8)).toEqual({ num: 1, den: 8 });
    expect(apngDelay(12)).toEqual({ num: 1, den: 12 });
    expect(apngDelay(24)).toEqual({ num: 1, den: 24 });
    expect(apngDelay(7.5)).toEqual({ num: 2, den: 15 });
    expect(apngDelay(1)).toEqual({ num: 1, den: 1 });
    expect(apngDelay(0.5)).toEqual({ num: 2, den: 1 });
    expect(apngDelay(60)).toEqual({ num: 1, den: 60 });
    const info = parseApng(encodeApng(run(), { fps: 7.5 }));
    expect(info.frames.map((f) => [f.delayNum, f.delayDen])).toEqual(new Array(6).fill([2, 15]));
  });

  it('is deterministic and does not modify its input', () => {
    const frames = run();
    const before = frames.map((f) => Buffer.from(f.data).toString('base64'));
    const first = encodeApng(frames, { fps: 12 });
    const second = encodeApng(run(), { fps: 12 });
    expect(Buffer.from(first).equals(Buffer.from(second))).toBe(true);
    expect(frames.map((f) => Buffer.from(f.data).toString('base64'))).toEqual(before);
  });

  it('accepts typed-array views that do not start at the beginning of their buffer', () => {
    const source = run().slice(0, 3);
    const padded = source.map((f) => {
      const big = new Uint8ClampedArray(f.data.length + 40);
      big.set(f.data, 20);
      return { width: f.width, height: f.height, data: big.subarray(20, 20 + f.data.length) };
    });
    expectLossless(parseApng(encodeApng(padded, { fps: 12 })), source);
  });

  it('refuses empty input, mixed sizes and a frame rate outside 0 to 60', () => {
    expect(() => encodeApng([], { fps: 12 })).toThrow(/no frames/i);
    expect(() => encodeApng([fixtureFrame(0), blank(32, 32)], { fps: 12 })).toThrow(/same size/i);
    for (const fps of [0, -2, 61, Number.NaN]) expect(() => encodeApng(run(), { fps })).toThrow(/fps/i);
  });
});

describe('APNG writer against upng-js limits', () => {
  const sizes: [number, number][] = [[1, 1], [2, 2], [3, 5], [8, 8], [16, 16], [32, 32], [64, 64]];

  it.each(sizes)('keeps all six noisy %ix%i frames with random alpha, untruncated and lossless', (w, h) => {
    const frames = Array.from({ length: 6 }, (_, i) => noiseFrame(w, h, i + 1));
    const info = parseApng(encodeApng(frames, { fps: 12 }));
    expect(info.numFrames).toBe(6);
    expectLossless(info, frames);
    expect(info.frames.map((f) => [f.delayNum, f.delayDen])).toEqual(new Array(6).fill([1, 12]));
  });

  it.each(sizes)('keeps all six noisy opaque %ix%i frames untruncated and lossless', (w, h) => {
    const frames = Array.from({ length: 6 }, (_, i) => noiseFrame(w, h, i + 20, 'opaque'));
    expectLossless(parseApng(encodeApng(frames, { fps: 8 })), frames);
  });

  it('keeps few-colour frames lossless too (palette path)', () => {
    const frames = Array.from({ length: 6 }, (_, i) => {
      const f = blank(12, 12);
      fillRect(f, i, 2, 5, 6, [200, 30 * i, 40, 255]);
      fillRect(f, 0, 9, 12, 3, [10, 10, 200, 128]);
      return f;
    });
    expectLossless(parseApng(encodeApng(frames, { fps: 12 })), frames);
  });

  const a = fixtureFrame(1);
  const b = fixtureFrame(6);
  const c = noiseFrame(16, 16, 77);
  const d = noiseFrame(16, 16, 78);
  const cases: [string, RgbaImage[]][] = [
    ['six identical frames', [a, a, a, a, a, a]],
    ['pairs of identical frames', [a, a, b, b, a, a]],
    ['identical frames between different ones', [a, b, b, b, b, a]],
    ['identical noisy frames', [c, c, d, d, c, c]],
    ['identical fully transparent frames', Array.from({ length: 4 }, () => blank(9, 9))],
  ];
  it.each(cases)('keeps count, order, timing and pixels for %s', (_name, frames) => {
    const info = parseApng(encodeApng(frames, { fps: 12 }));
    expect(info.numFrames).toBe(frames.length);
    expect(info.frames).toHaveLength(frames.length);
    expect(info.frames.map((f) => [f.delayNum, f.delayDen])).toEqual(new Array(frames.length).fill([1, 12]));
    expectLossless(info, frames);
  });

  it('keeps identical opaque frames lossless as well', () => {
    const solid = noiseFrame(20, 20, 5, 'opaque');
    const other = noiseFrame(20, 20, 6, 'opaque');
    const frames = [solid, solid, other, other, solid];
    const info = parseApng(encodeApng(frames, { fps: 10 }));
    expect(info.frames).toHaveLength(5);
    expectLossless(info, frames);
  });

  it('does not blend near-opaque or faint pixels into the previous frame (partial-alpha transitions)', () => {
    const base = blank(8, 8);
    fillRect(base, 0, 0, 8, 8, [200, 100, 50, 255]);
    const next = blank(8, 8);
    fillRect(next, 0, 0, 8, 8, [200, 100, 50, 255]);
    setPixel(next, 1, 1, [10, 200, 30, 230]);
    setPixel(next, 2, 2, [10, 200, 30, 221]);
    setPixel(next, 3, 3, [0, 0, 0, 0]);
    setPixel(next, 4, 4, [90, 90, 90, 100]);
    const faint = blank(8, 8);
    fillRect(faint, 0, 0, 8, 8, [200, 100, 50, 10]);
    const gone = blank(8, 8);
    fillRect(gone, 0, 0, 8, 8, [200, 100, 50, 0]);
    const frames = [base, next, faint, gone, base, next];
    expectLossless(parseApng(encodeApng(frames, { fps: 12 })), frames);
  });

  it('survives long random sequences with many alpha classes', () => {
    for (let seed = 1; seed <= 8; seed += 1) {
      const frames: RgbaImage[] = [];
      let previous = noiseFrame(11, 7, seed);
      for (let i = 0; i < 7; i += 1) {
        const next = { width: previous.width, height: previous.height, data: new Uint8ClampedArray(previous.data) };
        const changes = (seed * 3 + i * 5) % 11;
        for (let k = 0; k < changes; k += 1) {
          const p = ((seed * 31 + i * 17 + k * 13) % (11 * 7)) * 4;
          next.data[p + 3] = [0, 5, 20, 21, 128, 219, 220, 230, 254, 255][(seed + i + k) % 10]!;
          next.data[p] = (next.data[p]! + 77) % 256;
        }
        frames.push(next);
        previous = next;
      }
      expectLossless(parseApng(encodeApng(frames, { fps: 12 })), frames);
    }
  });

  it('documents the library limits the writer works around (canary: upng-js 2.1.0)', () => {
    const w = 8;
    const noisy = Array.from({ length: 6 }, (_, i) => noiseFrame(w, w, i + 1));
    const buffers = (list: RgbaImage[]): ArrayBuffer[] => list.map((f) => new Uint8Array(f.data).buffer);
    // UPNG.encode sizes its output as frame bytes * frame count + 100, which noisy tiny frames outgrow: the file loses its end.
    const truncated = UPNG.encode(buffers(noisy), w, w, 0, new Array(6).fill(83));
    expect(() => parseApng(new Uint8Array(truncated))).toThrow();

    // Its delta frames blend a nearly opaque new pixel over the old one, so the decoded pixel is not the source pixel.
    const base = blank(16, 16);
    fillRect(base, 0, 0, 16, 16, [200, 100, 50, 255]);
    const next = blank(16, 16);
    fillRect(next, 0, 0, 16, 16, [200, 100, 50, 255]);
    setPixel(next, 5, 5, [10, 200, 30, 230]);
    const blended = UPNG.encode(buffers([base, next]), 16, 16, 0, [83, 83]);
    const decoded = parseApng(new Uint8Array(blended));
    expect(mismatchingBytes(decoded.frames[1]!.canvas, next)).toBeGreaterThan(0);
  });
});
