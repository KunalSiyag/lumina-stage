import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { encode, type ImageData } from 'fast-png';
import { PNG } from 'pngjs';
import { describe, expect, it } from 'vitest';
import { decodeImage, decodePngBytes, isPng, pngHeaderSize } from '../../../../src/shared/image/decode';

const DEMO_DIR = path.resolve(__dirname, '../../../../public/demo');

/** Reference decode by pngjs, which expands every PNG flavour to 8-bit RGBA. */
function reference(bytes: Uint8Array): { width: number; height: number; data: Uint8Array } {
  const png = PNG.sync.read(Buffer.from(bytes));
  return { width: png.width, height: png.height, data: new Uint8Array(png.data) };
}

function expectSamePixels(bytes: Uint8Array): void {
  const decoded = decodePngBytes(bytes);
  const expected = reference(bytes);
  expect([decoded.width, decoded.height]).toEqual([expected.width, expected.height]);
  expect(decoded.data).toBeInstanceOf(Uint8ClampedArray);
  expect(Buffer.from(decoded.data.buffer, decoded.data.byteOffset, decoded.data.byteLength).equals(Buffer.from(expected.data))).toBe(true);
}

/** Deterministic pseudo-random bytes. */
function lcg(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state >>> 24;
  };
}

function packBits(values: number[], width: number, height: number, depth: 1 | 2 | 4): Uint8Array {
  const rowBytes = Math.ceil((width * depth) / 8);
  const out = new Uint8Array(rowBytes * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const bitPos = x * depth;
      out[y * rowBytes + (bitPos >> 3)]! |= values[y * width + x]! << (8 - depth - (bitPos & 7));
    }
  }
  return out;
}

function chunk(type: string, body: Uint8Array): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length, 0);
  head.write(type, 4, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlib.crc32(Buffer.concat([head.subarray(4), body])), 0);
  return Buffer.concat([head, body, crc]);
}

/** Inserts a chunk right after IHDR (offset 33). */
function withChunk(png: Uint8Array, type: string, body: Uint8Array): Uint8Array {
  return Buffer.concat([png.subarray(0, 33), chunk(type, body), png.subarray(33)]);
}

describe('decodePngBytes keeps native RGBA', () => {
  it('returns every alpha value 0..255 and the colour under it unchanged (no premultiplication)', () => {
    const png = new PNG({ width: 256, height: 4 });
    const next = lcg(7);
    for (let i = 0; i < 256 * 4; i += 1) {
      png.data[i * 4] = next();
      png.data[i * 4 + 1] = next();
      png.data[i * 4 + 2] = next();
      png.data[i * 4 + 3] = i % 256;
    }
    const bytes = PNG.sync.write(png);
    const decoded = decodePngBytes(bytes);
    expect(decoded.width).toBe(256);
    expect(Buffer.from(decoded.data).equals(Buffer.from(png.data))).toBe(true);
    // The colour hidden under alpha 0 and alpha 1 survives, which a canvas round trip would erase.
    expect([...decoded.data.subarray(0, 4)]).toEqual([...png.data.subarray(0, 4)]);
    expect(decoded.data[3]).toBe(0);
    expect(decoded.data[7]).toBe(1);
  });

  const demoFiles = fs.readdirSync(DEMO_DIR).filter((name) => name.endsWith('.png')).sort();
  it.each(demoFiles)('decodes demo/%s byte for byte like pngjs', (name) => {
    expectSamePixels(new Uint8Array(fs.readFileSync(path.join(DEMO_DIR, name))));
  });

  it('the fox strips really contain partial alpha, so the check above is not vacuous', () => {
    const decoded = decodePngBytes(new Uint8Array(fs.readFileSync(path.join(DEMO_DIR, 'fox-strip-idle.png'))));
    let partial = 0;
    for (let i = 3; i < decoded.data.length; i += 4) if (decoded.data[i]! > 0 && decoded.data[i]! < 255) partial += 1;
    expect(partial).toBeGreaterThan(100_000);
  });
});

describe('decodePngBytes handles every PNG flavour', () => {
  const W = 7;
  const H = 5;
  const cases: Array<{ name: string; image: ImageData }> = [];
  const next = lcg(99);
  const fill = (n: number, max = 255) => Uint8Array.from({ length: n }, () => next() % (max + 1));
  const fill16 = (n: number) => Uint16Array.from({ length: n }, () => (next() << 8) | next());

  cases.push({ name: 'gray 8', image: { width: W, height: H, data: fill(W * H), depth: 8, channels: 1 } });
  cases.push({ name: 'gray+alpha 8', image: { width: W, height: H, data: fill(W * H * 2), depth: 8, channels: 2 } });
  cases.push({ name: 'rgb 8', image: { width: W, height: H, data: fill(W * H * 3), depth: 8, channels: 3 } });
  cases.push({ name: 'rgba 8', image: { width: W, height: H, data: fill(W * H * 4), depth: 8, channels: 4 } });
  cases.push({ name: 'gray 16', image: { width: W, height: H, data: fill16(W * H), depth: 16, channels: 1 } });
  cases.push({ name: 'gray+alpha 16', image: { width: W, height: H, data: fill16(W * H * 2), depth: 16, channels: 2 } });
  cases.push({ name: 'rgb 16', image: { width: W, height: H, data: fill16(W * H * 3), depth: 16, channels: 3 } });
  cases.push({ name: 'rgba 16', image: { width: W, height: H, data: fill16(W * H * 4), depth: 16, channels: 4 } });
  for (const depth of [1, 2, 4] as const) {
    const values = Array.from({ length: W * H }, () => next() % (1 << depth));
    cases.push({ name: `gray ${depth}-bit`, image: { width: W, height: H, data: packBits(values, W, H, depth), depth, channels: 1 } });
  }
  for (const depth of [1, 2, 4, 8] as const) {
    const colors = 1 << depth;
    const palette = Array.from({ length: Math.min(colors, 16) }, (_, i) => [next(), next(), next(), i % 3 === 0 ? 255 : next()]);
    const values = Array.from({ length: W * H }, () => next() % palette.length);
    const data = depth === 8 ? Uint8Array.from(values) : packBits(values, W, H, depth);
    cases.push({ name: `indexed ${depth}-bit with tRNS`, image: { width: W, height: H, data, depth, channels: 1, palette } });
  }
  cases.push({
    name: 'indexed 8-bit without tRNS',
    image: { width: W, height: H, data: Uint8Array.from({ length: W * H }, (_, i) => i % 4), depth: 8, channels: 1, palette: [[1, 2, 3], [250, 5, 6], [7, 240, 8], [9, 10, 230]] },
  });

  it.each(cases)('$name', ({ image }) => {
    expectSamePixels(encode(image));
  });

  it('decodes an interlaced (Adam7) RGBA image', () => {
    const image: ImageData = { width: 9, height: 7, data: fill(9 * 7 * 4), depth: 8, channels: 4 };
    expectSamePixels(encode(image, { interlace: 'Adam7' }));
  });

  it('applies a colour-key tRNS chunk on RGB and on gray', () => {
    const rgb: ImageData = { width: 4, height: 3, data: Uint8Array.from({ length: 36 }, (_, i) => (i % 3 === 0 ? 10 : i % 3 === 1 ? 20 : 30)), depth: 8, channels: 3 };
    const keyed = withChunk(encode(rgb), 'tRNS', Uint8Array.of(0, 10, 0, 20, 0, 30));
    expectSamePixels(keyed);
    expect(decodePngBytes(keyed).data[3]).toBe(0);

    const gray: ImageData = { width: 4, height: 3, data: Uint8Array.from({ length: 12 }, (_, i) => (i % 2 ? 200 : 77)), depth: 8, channels: 1 };
    const keyedGray = withChunk(encode(gray), 'tRNS', Uint8Array.of(0, 77));
    expectSamePixels(keyedGray);
    expect(decodePngBytes(keyedGray).data[3]).toBe(0);
    expect(decodePngBytes(keyedGray).data[7]).toBe(255);
  });

  it('rejects truncated PNG data', () => {
    const bytes = encode({ width: 4, height: 4, data: new Uint8Array(64), depth: 8, channels: 4 });
    expect(() => decodePngBytes(bytes.subarray(0, 40))).toThrow();
  });
});

describe('decodeImage', () => {
  const bytes = encode({ width: 2, height: 1, data: Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8), depth: 8, channels: 4 });

  it('recognises PNG by signature only', () => {
    expect(isPng(bytes)).toBe(true);
    expect(isPng(Uint8Array.of(0xff, 0xd8, 0xff, 0xe0))).toBe(false);
    expect(isPng(new Uint8Array(0))).toBe(false);
  });

  it('accepts Uint8Array, ArrayBuffer and Blob input with the same result', async () => {
    const a = await decodeImage(bytes);
    const b = await decodeImage(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
    const c = await decodeImage(new Blob([bytes as Uint8Array<ArrayBuffer>]));
    for (const image of [a, b, c]) {
      expect([image.width, image.height]).toEqual([2, 1]);
      expect([...image.data]).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    }
  });

  it('says so when a non-PNG file cannot be decoded in this environment', async () => {
    await expect(decodeImage(Uint8Array.of(0xff, 0xd8, 0xff, 0xe0, 0, 0))).rejects.toThrow(/decode/i);
  });
});

describe('pngHeaderSize', () => {
  const whole = encode({ width: 300, height: 140, data: new Uint8Array(300 * 140 * 4), depth: 8, channels: 4 });

  it('reads the declared size without decoding', () => {
    expect(pngHeaderSize(whole)).toEqual({ width: 300, height: 140 });
  });

  it('still reads the size of a PNG truncated right after its header, which cannot be decoded', () => {
    const headerOnly = whole.subarray(0, 33);
    expect(() => decodePngBytes(headerOnly)).toThrow();
    expect(pngHeaderSize(headerOnly)).toEqual({ width: 300, height: 140 });
  });

  it('reads unsigned big-endian dimensions above the signed 31-bit boundary', () => {
    const header = Uint8Array.of(
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, // signature
      0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, // IHDR chunk header
      0xca, 0xfe, 0xba, 0xbe, 0x7f, 0xff, 0xff, 0xff, // width and height
    );
    expect(pngHeaderSize(header)).toEqual({ width: 0xcafebabe, height: 0x7fffffff });
  });

  it('returns null when there is no readable PNG header', () => {
    expect(pngHeaderSize(whole.subarray(0, 23))).toBeNull();
    expect(pngHeaderSize(new Uint8Array(0))).toBeNull();
    const jpeg = Uint8Array.of(0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0);
    expect(pngHeaderSize(jpeg)).toBeNull();
    const notIhdr = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x44, 0x41, 0x54, 0, 0, 0, 0, 0, 0, 0, 0);
    expect(pngHeaderSize(notIhdr)).toBeNull();
  });
});
