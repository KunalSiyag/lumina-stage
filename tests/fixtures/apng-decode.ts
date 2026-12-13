import { crc32 } from 'node:zlib';
import { PNG } from 'pngjs';

/**
 * A test-only APNG reader written from the PNG 3rd edition text: a chunk walker that checks every CRC and the
 * sequence numbers, frames decoded with pngjs (not the library that wrote them), and a compositor that applies
 * the dispose and blend operations exactly as the specification describes.
 */
export interface ApngFrameInfo {
  sequence: number;
  width: number;
  height: number;
  x: number;
  y: number;
  delayNum: number;
  delayDen: number;
  disposeOp: number;
  blendOp: number;
  /** The frame's own pixels (straight RGBA, as stored). */
  pixels: Uint8Array;
  /** The canvas after this frame was drawn: what a viewer shows during its delay. */
  canvas: Uint8Array;
}

export interface ApngInfo {
  width: number;
  height: number;
  /** acTL fields, or null when the file has no animation control chunk. */
  numFrames: number | null;
  numPlays: number | null;
  chunkTypes: string[];
  frames: ApngFrameInfo[];
}

interface Chunk {
  type: string;
  data: Uint8Array;
}

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

export function readChunks(bytes: Uint8Array): Chunk[] {
  for (let i = 0; i < 8; i += 1) if (bytes[i] !== SIGNATURE[i]) throw new Error('Not a PNG signature.');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const chunks: Chunk[] = [];
  let p = 8;
  while (p < bytes.length) {
    if (p + 12 > bytes.length) throw new Error(`Truncated chunk header at ${p}.`);
    const length = view.getUint32(p);
    const type = String.fromCharCode(...bytes.subarray(p + 4, p + 8));
    if (p + 12 + length > bytes.length) throw new Error(`Chunk ${type} claims ${length} bytes but the file ends first.`);
    const data = bytes.subarray(p + 8, p + 8 + length);
    const stored = view.getUint32(p + 8 + length);
    const actual = crc32(bytes.subarray(p + 4, p + 8 + length));
    if (stored !== actual) throw new Error(`Bad CRC in ${type} chunk at ${p}.`);
    chunks.push({ type, data });
    p += 12 + length;
  }
  return chunks;
}

function buildChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i += 1) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

function standalonePng(ihdr: Uint8Array, width: number, height: number, extra: Chunk[], idat: Uint8Array[]): Buffer {
  const header = new Uint8Array(ihdr);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  const parts: Uint8Array[] = [Uint8Array.from(SIGNATURE), buildChunk('IHDR', header)];
  for (const chunk of extra) parts.push(buildChunk(chunk.type, chunk.data));
  const joined = new Uint8Array(idat.reduce((n, d) => n + d.length, 0));
  let o = 0;
  for (const d of idat) {
    joined.set(d, o);
    o += d.length;
  }
  parts.push(buildChunk('IDAT', joined), buildChunk('IEND', new Uint8Array(0)));
  return Buffer.concat(parts);
}

function over(source: Uint8Array, s: number, target: Uint8Array, t: number): void {
  const fa = source[s + 3]!;
  if (fa === 255) {
    target.set(source.subarray(s, s + 4), t);
    return;
  }
  if (fa === 0) return;
  const ba = target[t + 3]!;
  const a = fa / 255;
  const b = ba / 255;
  const outA = a + b * (1 - a);
  for (let c = 0; c < 3; c += 1) target[t + c] = Math.round((source[s + c]! * a + target[t + c]! * b * (1 - a)) / outA);
  target[t + 3] = Math.round(outA * 255);
}

export function parseApng(bytes: Uint8Array): ApngInfo {
  const chunks = readChunks(bytes);
  const types = chunks.map((c) => c.type);
  if (types[0] !== 'IHDR') throw new Error('The first chunk is not IHDR.');
  if (types[types.length - 1] !== 'IEND') throw new Error('The last chunk is not IEND (truncated file?).');
  const ihdr = chunks[0]!.data;
  const width = new DataView(ihdr.buffer, ihdr.byteOffset).getUint32(0);
  const height = new DataView(ihdr.buffer, ihdr.byteOffset).getUint32(4);
  const shared = chunks.filter((c) => c.type === 'PLTE' || c.type === 'tRNS');

  const actl = chunks.find((c) => c.type === 'acTL');
  const info: ApngInfo = { width, height, numFrames: null, numPlays: null, chunkTypes: types, frames: [] };
  if (actl) {
    const v = new DataView(actl.data.buffer, actl.data.byteOffset);
    info.numFrames = v.getUint32(0);
    info.numPlays = v.getUint32(4);
  }

  interface Pending {
    sequence: number;
    w: number;
    h: number;
    x: number;
    y: number;
    delayNum: number;
    delayDen: number;
    disposeOp: number;
    blendOp: number;
    data: Uint8Array[];
  }
  const pending: Pending[] = [];
  let expectedSequence = 0;
  let seenIdat = false;
  for (const chunk of chunks) {
    const v = new DataView(chunk.data.buffer, chunk.data.byteOffset, chunk.data.byteLength);
    if (chunk.type === 'fcTL') {
      if (v.getUint32(0) !== expectedSequence) throw new Error(`fcTL sequence ${v.getUint32(0)}, expected ${expectedSequence}.`);
      expectedSequence += 1;
      pending.push({
        sequence: v.getUint32(0),
        w: v.getUint32(4),
        h: v.getUint32(8),
        x: v.getUint32(12),
        y: v.getUint32(16),
        delayNum: v.getUint16(20),
        delayDen: v.getUint16(22),
        disposeOp: chunk.data[24]!,
        blendOp: chunk.data[25]!,
        data: [],
      });
    } else if (chunk.type === 'IDAT') {
      seenIdat = true;
      if (pending.length === 1) pending[0]!.data.push(chunk.data);
    } else if (chunk.type === 'fdAT') {
      if (!seenIdat) throw new Error('fdAT before IDAT.');
      if (v.getUint32(0) !== expectedSequence) throw new Error(`fdAT sequence ${v.getUint32(0)}, expected ${expectedSequence}.`);
      expectedSequence += 1;
      pending[pending.length - 1]!.data.push(chunk.data.subarray(4));
    }
  }

  const canvas = new Uint8Array(width * height * 4);
  let previous: Pending | null = null;
  let savedBeforePrevious: Uint8Array | null = null;
  for (const frame of pending) {
    if (previous) {
      if (previous.disposeOp === 1 || (previous.disposeOp === 2 && !savedBeforePrevious)) {
        for (let y = 0; y < previous.h; y += 1) canvas.fill(0, ((previous.y + y) * width + previous.x) * 4, ((previous.y + y) * width + previous.x + previous.w) * 4);
      } else if (previous.disposeOp === 2 && savedBeforePrevious) {
        canvas.set(savedBeforePrevious);
      }
    }
    savedBeforePrevious = frame.disposeOp === 2 ? canvas.slice() : null;
    const decoded = PNG.sync.read(standalonePng(ihdr, frame.w, frame.h, shared, frame.data));
    const pixels = new Uint8Array(decoded.data);
    for (let y = 0; y < frame.h; y += 1) {
      for (let x = 0; x < frame.w; x += 1) {
        const s = (y * frame.w + x) * 4;
        const t = ((frame.y + y) * width + frame.x + x) * 4;
        if (frame.blendOp === 0) canvas.set(pixels.subarray(s, s + 4), t);
        else over(pixels, s, canvas, t);
      }
    }
    info.frames.push({
      sequence: frame.sequence,
      width: frame.w,
      height: frame.h,
      x: frame.x,
      y: frame.y,
      delayNum: frame.delayNum,
      delayDen: frame.delayDen === 0 ? 100 : frame.delayDen,
      disposeOp: frame.disposeOp,
      blendOp: frame.blendOp,
      pixels,
      canvas: canvas.slice(),
    });
    previous = frame;
  }
  return info;
}
