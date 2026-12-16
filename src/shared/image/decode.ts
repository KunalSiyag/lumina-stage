import { decode as decodePng } from 'fast-png';
import type { RgbaImage } from './rgba';

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

export function isPng(bytes: Uint8Array): boolean {
  return bytes.length >= 8 && PNG_SIGNATURE.every((value, i) => bytes[i] === value);
}

/**
 * The dimensions a PNG declares in its IHDR header, read without decoding anything: the honest
 * size of bytes that cannot be decoded (for example a truncated stream), so a caller that paid
 * for them can still describe what it offers for download. Null when there is no PNG header.
 */
export function pngHeaderSize(bytes: Uint8Array): { width: number; height: number } | null {
  if (!isPng(bytes) || bytes.length < 24) return null;
  if (String.fromCharCode(bytes[12]!, bytes[13]!, bytes[14]!, bytes[15]!) !== 'IHDR') return null;
  const width = ((bytes[16]! << 24) | (bytes[17]! << 16) | (bytes[18]! << 8) | bytes[19]!) >>> 0;
  const height = ((bytes[20]! << 24) | (bytes[21]! << 16) | (bytes[22]! << 8) | bytes[23]!) >>> 0;
  return { width, height };
}

/** Reads one sample of `depth` bits (1, 2, 4 or 8) from a packed row. */
function packedSample(data: ArrayLike<number>, rowStart: number, x: number, depth: number): number {
  if (depth === 8) return data[rowStart + x]!;
  const bit = x * depth;
  return (data[rowStart + (bit >> 3)]! >> (8 - depth - (bit & 7))) & ((1 << depth) - 1);
}

/**
 * Exact PNG to straight RGBA8: every colour type and bit depth, tRNS included, with no colour
 * management and no premultiplication, so the bytes equal what a PNG library reports. Samples that are
 * not 8-bit are scaled to 0..255 with rounding (v * 255 / max), the way pngjs does it. Pixels matched by a
 * colour-key tRNS chunk become [0, 0, 0, 0] (also pngjs behaviour); the spec leaves their colour undefined.
 */
export function decodePngBytes(bytes: Uint8Array): RgbaImage {
  const png = decodePng(bytes);
  const { width, height, data, depth, channels, palette, transparency } = png;
  const out = new Uint8ClampedArray(width * height * 4);

  if (palette) {
    const rowBytes = Math.ceil((width * depth) / 8);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const color = palette[packedSample(data, y * rowBytes, x, depth)];
        if (!color) throw new RangeError('The PNG refers to a palette entry that does not exist.');
        out.set([color[0]!, color[1]!, color[2]!, color[3] ?? 255], (y * width + x) * 4);
      }
    }
    return { width, height, data: out };
  }

  const max = (1 << depth) - 1;
  const rowBytes = depth < 8 ? Math.ceil((width * depth) / 8) : 0;
  const scale = (raw: number): number => (depth === 8 ? raw : Math.round((raw * 255) / max));
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const o = (y * width + x) * 4;
      if (channels === 1) {
        const raw = depth < 8 ? packedSample(data, y * rowBytes, x, depth) : data[y * width + x]!;
        const v = scale(raw);
        const keyed = transparency !== undefined && transparency.length > 0 && transparency[0] === raw;
        if (!keyed) out.set([v, v, v, 255], o);
      } else if (channels === 2) {
        const p = (y * width + x) * 2;
        const v = scale(data[p]!);
        out.set([v, v, v, scale(data[p + 1]!)], o);
      } else if (channels === 3) {
        const p = (y * width + x) * 3;
        const r = data[p]!;
        const g = data[p + 1]!;
        const b = data[p + 2]!;
        const keyed = transparency !== undefined && transparency.length >= 3 && transparency[0] === r && transparency[1] === g && transparency[2] === b;
        if (!keyed) out.set([scale(r), scale(g), scale(b), 255], o);
      } else {
        const p = (y * width + x) * 4;
        out.set([scale(data[p]!), scale(data[p + 1]!), scale(data[p + 2]!), scale(data[p + 3]!)], o);
      }
    }
  }
  return { width, height, data: out };
}

/**
 * Formats other than PNG (JPEG, WebP, ...) go through the browser decoder. That path is lossy for
 * partial alpha because canvases store premultiplied pixels, which is why PNG never takes it.
 */
async function decodeWithBrowser(bytes: Uint8Array): Promise<RgbaImage> {
  if (typeof createImageBitmap !== 'function') {
    throw new Error('This environment cannot decode images other than PNG (createImageBitmap is not available).');
  }
  const bitmap = await createImageBitmap(new Blob([bytes as Uint8Array<ArrayBuffer>]), {
    premultiplyAlpha: 'none',
    colorSpaceConversion: 'none',
  });
  try {
    const { width, height } = bitmap;
    const canvas = typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(width, height) : Object.assign(document.createElement('canvas'), { width, height });
    const context = canvas.getContext('2d', { willReadFrequently: true }) as OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null;
    if (!context) throw new Error('A 2D canvas is not available to decode the image.');
    context.drawImage(bitmap, 0, 0);
    const pixels = context.getImageData(0, 0, width, height);
    return { width, height, data: new Uint8ClampedArray(pixels.data) };
  } finally {
    bitmap.close();
  }
}

export type ImageSource = Blob | ArrayBuffer | Uint8Array;

async function toBytes(source: ImageSource): Promise<Uint8Array> {
  if (source instanceof Uint8Array) return source;
  if (source instanceof ArrayBuffer) return new Uint8Array(source);
  return new Uint8Array(await source.arrayBuffer());
}

/** PNG decodes losslessly in pure code (worker-safe); anything else falls back to the browser. */
export async function decodeImage(source: ImageSource): Promise<RgbaImage> {
  const bytes = await toBytes(source);
  return isPng(bytes) ? decodePngBytes(bytes) : decodeWithBrowser(bytes);
}
