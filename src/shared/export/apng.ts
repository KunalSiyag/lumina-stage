import type { RgbaImage } from '../image/rgba';
import { encodePng } from './png';
import { assertFps, assertFrames, ownBytes } from './validate';

export interface ApngOptions {
  fps: number;
  /** Loop forever (the default). `false` plays once. */
  loop?: boolean;
}

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const U16_MAX = 65535;

/**
 * A frame time of exactly 1/fps second as the fraction APNG stores, in lowest terms for whole and simple fractional rates
 * (12 fps is 1/12, 7.5 fps is 2/15). A rate with no short exact fraction falls back to thousandths of a second.
 */
export function apngDelay(fps: number): { num: number; den: number } {
  assertFps(fps);
  const target = 1 / fps;
  for (let den = 1; den <= 1000; den += 1) {
    const num = Math.round(den * target);
    if (num >= 1 && num <= U16_MAX && Math.abs(num / den - target) < 1e-12) return { num, den };
  }
  return { num: Math.min(U16_MAX, Math.max(1, Math.round(target * 1000))), den: 1000 };
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const byte of bytes) c = CRC_TABLE[(c ^ byte) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** length, type, data, CRC over type and data. */
function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i += 1) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

/** The zlib stream inside a PNG, which is what an APNG frame's IDAT or fdAT chunks carry. */
function imageDataOf(png: Uint8Array): Uint8Array {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const parts: Uint8Array[] = [];
  for (let p = 8; p + 8 <= png.length; ) {
    const length = view.getUint32(p);
    const type = String.fromCharCode(png[p + 4]!, png[p + 5]!, png[p + 6]!, png[p + 7]!);
    if (type === 'IDAT') parts.push(png.subarray(p + 8, p + 8 + length));
    p += 12 + length;
  }
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/**
 * Lossless APNG: every frame is a full-canvas, 8-bit RGBA image written with blend_op SOURCE and dispose_op NONE, so no
 * frame depends on another and identical neighbours stay separate frames. A viewer that does not know APNG shows frame 1.
 *
 * upng-js 2.1.0 is deliberately not used to encode. It sizes its output as frame bytes x count + 100 and silently cuts the
 * file short on noisy small frames (fixed on its master branch, not in the published package). It also turns repeated
 * frames into 1x1 blended deltas, its blend step changes nearly-opaque pixels, and it writes every delay as n/1000 s.
 */
export function encodeApng(frames: readonly RgbaImage[], options: ApngOptions): Uint8Array<ArrayBuffer> {
  assertFps(options.fps);
  const { width, height } = assertFrames(frames);
  const { num, den } = apngDelay(options.fps);

  const header = new Uint8Array(13);
  const headerView = new DataView(header.buffer);
  headerView.setUint32(0, width);
  headerView.setUint32(4, height);
  header.set([8, 6, 0, 0, 0], 8);

  const animation = new Uint8Array(8);
  const animationView = new DataView(animation.buffer);
  animationView.setUint32(0, frames.length);
  animationView.setUint32(4, options.loop === false ? 1 : 0);

  const pieces: Uint8Array[] = [Uint8Array.from(SIGNATURE), chunk('IHDR', header), chunk('acTL', animation)];
  let sequence = 0;
  frames.forEach((frame, n) => {
    const control = new Uint8Array(26);
    const view = new DataView(control.buffer);
    view.setUint32(0, sequence);
    sequence += 1;
    view.setUint32(4, width);
    view.setUint32(8, height);
    view.setUint16(20, num);
    view.setUint16(22, den);
    pieces.push(chunk('fcTL', control));

    const data = imageDataOf(encodePng(frame));
    if (n === 0) {
      pieces.push(chunk('IDAT', data));
    } else {
      const body = new Uint8Array(4 + data.length);
      new DataView(body.buffer).setUint32(0, sequence);
      sequence += 1;
      body.set(data, 4);
      pieces.push(chunk('fdAT', body));
    }
  });
  pieces.push(chunk('IEND', new Uint8Array(0)));

  const out = new Uint8Array(pieces.reduce((sum, piece) => sum + piece.length, 0));
  let at = 0;
  for (const piece of pieces) {
    out.set(piece, at);
    at += piece.length;
  }
  return ownBytes(out);
}
