import { describe, expect, it } from 'vitest';
import { encodeGif, gifDelayCs } from '../../../../src/shared/export/gif';
import type { RgbaImage } from '../../../../src/shared/image/rgba';
import { parseGif } from '../../../fixtures/gif-decode';
import { fixtureFrame, noiseFrame, standardClips } from '../../../fixtures/sprite-fixture';
import { blank, fillRect } from '../../../fixtures/synthetic';
import { writeEvidence } from '../../../fixtures/evidence';

const run = (gradient = false): RgbaImage[] => standardClips({ gradient })[1]!.frames;

/** Expected GIF view of a source frame: alpha >= 128 is opaque, anything else is empty. */
function expectedAlpha(frame: RgbaImage): number[] {
  const out: number[] = [];
  for (let i = 3; i < frame.data.length; i += 4) out.push(frame.data[i]! >= 128 ? 255 : 0);
  return out;
}

function decodedAlpha(rgba: Uint8Array): number[] {
  const out: number[] = [];
  for (let i = 3; i < rgba.length; i += 4) out.push(rgba[i]!);
  return out;
}

describe('GIF writer (VAL-EXPORT-005)', () => {
  it('writes GIF89a with six frames, six 8 cs delays and an infinite loop for the 12 fps run clip', () => {
    const bytes = encodeGif(run(), { fps: 12 });
    const file = writeEvidence('hero-run.gif', bytes);
    const gif = parseGif(bytes);
    console.log('gif file', file, 'signature', gif.signature, 'frames', gif.imageCount, 'delays', gif.frames.map((f) => f.delayCs).join(','), 'loop', gif.loopCount);
    expect(gif.signature).toBe('GIF89a');
    expect([gif.width, gif.height]).toEqual([64, 64]);
    expect(gif.imageCount).toBe(6);
    expect(gif.controlCount).toBe(6);
    expect(gif.frames).toHaveLength(6);
    expect(gif.frames.map((f) => f.delayCs)).toEqual([8, 8, 8, 8, 8, 8]);
    expect(gif.loopCount).toBe(0);
    expect(bytes[bytes.length - 1]).toBe(0x3b);
  });

  it('decodes to six frames in source order with only alpha 0 and 255, partial alpha included', () => {
    const frames = run();
    const gif = parseGif(encodeGif(frames, { fps: 12 }));
    const partial = frames.some((f) => Array.from({ length: f.width * f.height }, (_, i) => f.data[i * 4 + 3]!).some((a) => a > 0 && a < 255));
    expect(partial).toBe(true);
    const unique = new Set<number>();
    gif.frames.forEach((frame, i) => {
      const alpha = decodedAlpha(frame.rgba);
      alpha.forEach((a) => unique.add(a));
      expect(alpha).toEqual(expectedAlpha(frames[i]!));
    });
    console.log('unique decoded alpha values', [...unique].sort((a, b) => a - b).join(','));
    expect([...unique].sort((a, b) => a - b)).toEqual([0, 255]);
  });

  it('keeps flat colours exactly when the clip needs at most 255 colours', () => {
    const frames = run();
    const gif = parseGif(encodeGif(frames, { fps: 12 }));
    gif.frames.forEach((frame, i) => {
      const source = frames[i]!;
      for (let p = 0; p < source.width * source.height; p += 1) {
        if (source.data[p * 4 + 3]! < 128) continue;
        for (let c = 0; c < 3; c += 1) expect(frame.rgba[p * 4 + c]).toBe(source.data[p * 4 + c]);
      }
    });
  });

  it('puts each decoded frame closest to its own source when colours must be quantized', () => {
    const frames = run(true);
    const bytes = encodeGif(frames, { fps: 12 });
    const gif = parseGif(bytes);
    expect(gif.imageCount).toBe(6);
    const error = (a: Uint8Array, b: RgbaImage): number => {
      let sum = 0;
      let n = 0;
      for (let p = 0; p < b.width * b.height; p += 1) {
        if (b.data[p * 4 + 3]! < 128) continue;
        for (let c = 0; c < 3; c += 1) sum += Math.abs(a[p * 4 + c]! - b.data[p * 4 + c]!);
        n += 3;
      }
      return sum / n;
    };
    gif.frames.forEach((frame, i) => {
      const own = error(frame.rgba, frames[i]!);
      expect(own).toBeLessThan(20);
      frames.forEach((other, j) => {
        if (j !== i) expect(error(frame.rgba, other)).toBeGreaterThan(own);
      });
      expect(decodedAlpha(frame.rgba)).toEqual(expectedAlpha(frames[i]!));
    });
    expect(gif.globalPaletteSize).toBeLessThanOrEqual(256);
  });

  it('treats alpha 127 as empty and 128 as solid, and marks transparency with disposal 2', () => {
    const frame = blank(4, 1);
    frame.data.set([10, 20, 30, 127, 10, 20, 30, 128, 40, 50, 60, 255, 1, 2, 3, 0]);
    const gif = parseGif(encodeGif([frame, frame], { fps: 12 }));
    expect(decodedAlpha(gif.frames[0]!.rgba)).toEqual([0, 255, 255, 0]);
    expect(gif.frames[0]!.transparentIndex).not.toBeNull();
    expect(gif.frames[0]!.disposal).toBe(2);
  });

  it('writes no transparency index when nothing is transparent', () => {
    const solid = noiseFrame(16, 16, 3, 'opaque');
    const gif = parseGif(encodeGif([solid, solid], { fps: 10 }));
    for (const frame of gif.frames) {
      expect(frame.transparentIndex).toBeNull();
      expect(decodedAlpha(frame.rgba).every((a) => a === 255)).toBe(true);
    }
  });

  it('quantizes a noisy opaque frame to at most 256 colours without throwing', () => {
    const noisy = noiseFrame(64, 64, 9, 'opaque');
    const gif = parseGif(encodeGif([noisy, noiseFrame(64, 64, 10, 'opaque')], { fps: 12 }));
    expect(gif.imageCount).toBe(2);
    expect(gif.globalPaletteSize).toBeLessThanOrEqual(256);
  });

  it('survives fully transparent frames and 1x1 frames', () => {
    const empty = blank(8, 8);
    const gifEmpty = parseGif(encodeGif([empty, empty, empty], { fps: 12 }));
    expect(gifEmpty.imageCount).toBe(3);
    expect(gifEmpty.frames.every((f) => decodedAlpha(f.rgba).every((a) => a === 0))).toBe(true);

    const dot = blank(1, 1);
    fillRect(dot, 0, 0, 1, 1, [9, 8, 7, 255]);
    const gifDot = parseGif(encodeGif([dot], { fps: 12 }));
    expect([gifDot.width, gifDot.height, gifDot.imageCount]).toEqual([1, 1, 1]);
    expect(Array.from(gifDot.frames[0]!.rgba)).toEqual([9, 8, 7, 255]);
  });

  it('plays once when looping is off and uses a delay of 100/fps hundredths, at least 2', () => {
    const once = parseGif(encodeGif(run(), { fps: 12, loop: false }));
    expect(once.loopCount).toBeNull();
    expect(gifDelayCs(12)).toBe(8);
    expect(gifDelayCs(10)).toBe(10);
    expect(gifDelayCs(24)).toBe(4);
    expect(gifDelayCs(60)).toBe(2);
    expect(gifDelayCs(1)).toBe(100);
    const slow = parseGif(encodeGif(run(), { fps: 10 }));
    expect(slow.frames.map((f) => f.delayCs)).toEqual([10, 10, 10, 10, 10, 10]);
  });

  it('stays fast on white noise by binning colours more coarsely (gifenc slows sharply with occupied bins)', () => {
    const frames = Array.from({ length: 8 }, (_, i) => noiseFrame(256, 256, i + 50, 'opaque'));
    const started = performance.now();
    const gif = parseGif(encodeGif(frames, { fps: 12 }));
    const seconds = (performance.now() - started) / 1000;
    console.log('8 frames of 256x256 white noise took', seconds.toFixed(2), 's');
    expect(gif.imageCount).toBe(8);
    expect(gif.globalPaletteSize).toBeLessThanOrEqual(256);
    expect(seconds).toBeLessThan(8);
  }, 60000);

  it('is deterministic and does not modify its input', () => {
    const frames = run(true);
    const before = frames.map((f) => Buffer.from(f.data).toString('base64'));
    const first = encodeGif(frames, { fps: 12 });
    const second = encodeGif(run(true), { fps: 12 });
    expect(Buffer.from(first).equals(Buffer.from(second))).toBe(true);
    expect(frames.map((f) => Buffer.from(f.data).toString('base64'))).toEqual(before);
  });

  it('refuses empty input, mixed sizes and a frame rate outside 0 to 60', () => {
    expect(() => encodeGif([], { fps: 12 })).toThrow(/no frames/i);
    expect(() => encodeGif([fixtureFrame(0), blank(32, 32)], { fps: 12 })).toThrow(/same size/i);
    for (const fps of [0, -1, 61, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => encodeGif(run(), { fps })).toThrow(/fps/i);
    }
  });
});
