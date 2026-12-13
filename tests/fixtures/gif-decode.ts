/**
 * A test-only GIF89a reader written from the specification, so GIF exports are checked by code that shares
 * nothing with gifenc: block walker, LZW decoder and a canvas compositor that honours disposal methods.
 */
export interface GifFrameInfo {
  delayCs: number;
  disposal: number;
  transparentIndex: number | null;
  left: number;
  top: number;
  width: number;
  height: number;
  hasLocalPalette: boolean;
  /** What the viewer shows during this frame: the canvas after drawing it. Straight RGBA, alpha 0 or 255. */
  rgba: Uint8Array;
}

export interface GifInfo {
  signature: string;
  width: number;
  height: number;
  /** Image descriptors found. */
  imageCount: number;
  /** Graphic control extensions found. */
  controlCount: number;
  /** NETSCAPE2.0 loop count (0 = forever), or null when the extension is absent. */
  loopCount: number | null;
  globalPaletteSize: number;
  frames: GifFrameInfo[];
}

function readSubBlocks(bytes: Uint8Array, start: number): { data: Uint8Array; next: number } {
  const chunks: Uint8Array[] = [];
  let p = start;
  for (;;) {
    const size = bytes[p]!;
    p += 1;
    if (size === 0) break;
    chunks.push(bytes.subarray(p, p + size));
    p += size;
  }
  const data = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let o = 0;
  for (const c of chunks) {
    data.set(c, o);
    o += c.length;
  }
  return { data, next: p };
}

function lzwDecode(data: Uint8Array, minCodeSize: number, pixelCount: number): Uint8Array {
  const clear = 1 << minCodeSize;
  const end = clear + 1;
  const out = new Uint8Array(pixelCount);
  let outPos = 0;
  let codeSize = minCodeSize + 1;
  let table: number[][] = [];
  const reset = (): void => {
    table = [];
    for (let i = 0; i < clear; i += 1) table.push([i]);
    table.push([], []);
    codeSize = minCodeSize + 1;
  };
  reset();
  let bitBuf = 0;
  let bitCount = 0;
  let pos = 0;
  let previous: number[] | null = null;
  while (outPos < pixelCount) {
    while (bitCount < codeSize && pos < data.length) {
      bitBuf |= data[pos]! << bitCount;
      pos += 1;
      bitCount += 8;
    }
    if (bitCount < codeSize) break;
    const code = bitBuf & ((1 << codeSize) - 1);
    bitBuf >>>= codeSize;
    bitCount -= codeSize;
    if (code === clear) {
      reset();
      previous = null;
      continue;
    }
    if (code === end) break;
    let entry: number[];
    if (code < table.length) {
      entry = table[code]!;
    } else if (code === table.length && previous) {
      entry = [...previous, previous[0]!];
    } else {
      throw new Error(`Invalid LZW code ${code} with ${table.length} entries.`);
    }
    for (const value of entry) {
      if (outPos < pixelCount) out[outPos] = value;
      outPos += 1;
    }
    if (previous && table.length < 4096) {
      table.push([...previous, entry[0]!]);
      if (table.length === 1 << codeSize && codeSize < 12) codeSize += 1;
    }
    previous = entry;
  }
  if (outPos < pixelCount) throw new Error(`LZW stream ended after ${outPos} of ${pixelCount} pixels.`);
  return out;
}

export function parseGif(bytes: Uint8Array): GifInfo {
  const signature = String.fromCharCode(...bytes.subarray(0, 6));
  const u16 = (p: number): number => bytes[p]! | (bytes[p + 1]! << 8);
  const width = u16(6);
  const height = u16(8);
  const lsd = bytes[10]!;
  let p = 13;
  let globalPalette: Uint8Array = new Uint8Array(0);
  let globalPaletteSize = 0;
  if (lsd & 0x80) {
    globalPaletteSize = 1 << ((lsd & 7) + 1);
    globalPalette = bytes.subarray(p, p + globalPaletteSize * 3);
    p += globalPaletteSize * 3;
  }
  const info: GifInfo = { signature, width, height, imageCount: 0, controlCount: 0, loopCount: null, globalPaletteSize, frames: [] };
  const canvas = new Uint8Array(width * height * 4);
  let pending: { delayCs: number; disposal: number; transparentIndex: number | null } | null = null;
  let previousDisposal = 0;
  let previousRect = { left: 0, top: 0, width: 0, height: 0 };
  let beforePrevious: Uint8Array | null = null;
  for (;;) {
    const introducer = bytes[p]!;
    p += 1;
    if (introducer === 0x3b) break;
    if (introducer === 0x21) {
      const label = bytes[p]!;
      p += 1;
      if (label === 0xf9) {
        const size = bytes[p]!;
        const packed = bytes[p + 1]!;
        pending = {
          delayCs: u16(p + 2),
          disposal: (packed >> 2) & 7,
          transparentIndex: packed & 1 ? bytes[p + 4]! : null,
        };
        info.controlCount += 1;
        p += 1 + size + 1;
        continue;
      }
      if (label === 0xff) {
        const size = bytes[p]!;
        const id = String.fromCharCode(...bytes.subarray(p + 1, p + 1 + size));
        const blocks = readSubBlocks(bytes, p + 1 + size);
        if (id === 'NETSCAPE2.0' && blocks.data[0] === 1) info.loopCount = blocks.data[1]! | (blocks.data[2]! << 8);
        p = blocks.next;
        continue;
      }
      p = readSubBlocks(bytes, p).next;
      continue;
    }
    if (introducer !== 0x2c) throw new Error(`Unknown GIF block 0x${introducer.toString(16)} at ${p - 1}.`);
    info.imageCount += 1;
    const left = u16(p);
    const top = u16(p + 2);
    const fw = u16(p + 4);
    const fh = u16(p + 6);
    const packed = bytes[p + 8]!;
    p += 9;
    let palette: Uint8Array = globalPalette;
    const hasLocalPalette = Boolean(packed & 0x80);
    if (hasLocalPalette) {
      const size = 1 << ((packed & 7) + 1);
      palette = bytes.subarray(p, p + size * 3);
      p += size * 3;
    }
    if (packed & 0x40) throw new Error('Interlaced GIFs are not supported by this test decoder.');
    const minCodeSize = bytes[p]!;
    p += 1;
    const blocks = readSubBlocks(bytes, p);
    p = blocks.next;
    const indices = lzwDecode(blocks.data, minCodeSize, fw * fh);

    const control = pending ?? { delayCs: 0, disposal: 0, transparentIndex: null };
    pending = null;

    if (previousDisposal === 2) {
      for (let y = 0; y < previousRect.height; y += 1) {
        for (let x = 0; x < previousRect.width; x += 1) {
          canvas.fill(0, ((previousRect.top + y) * width + previousRect.left + x) * 4, ((previousRect.top + y) * width + previousRect.left + x) * 4 + 4);
        }
      }
    } else if (previousDisposal === 3 && beforePrevious) {
      canvas.set(beforePrevious);
    }
    beforePrevious = control.disposal === 3 ? canvas.slice() : null;

    for (let y = 0; y < fh; y += 1) {
      for (let x = 0; x < fw; x += 1) {
        const index = indices[y * fw + x]!;
        if (control.transparentIndex !== null && index === control.transparentIndex) continue;
        const o = ((top + y) * width + left + x) * 4;
        canvas[o] = palette[index * 3]!;
        canvas[o + 1] = palette[index * 3 + 1]!;
        canvas[o + 2] = palette[index * 3 + 2]!;
        canvas[o + 3] = 255;
      }
    }
    info.frames.push({
      delayCs: control.delayCs,
      disposal: control.disposal,
      transparentIndex: control.transparentIndex,
      left,
      top,
      width: fw,
      height: fh,
      hasLocalPalette,
      rgba: canvas.slice(),
    });
    previousDisposal = control.disposal;
    previousRect = { left, top, width: fw, height: fh };
  }
  return info;
}
