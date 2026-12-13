/** Straight (non-premultiplied) 8-bit RGBA, top-left origin, row-major. */
export interface RgbaImage {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

/** An integer pixel rectangle, top-left origin. Same shape as the store's `Box`. */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function createImage(width: number, height: number): RgbaImage {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new RangeError(`Image size must be positive integers, got ${width}x${height}.`);
  }
  return { width, height, data: new Uint8ClampedArray(width * height * 4) };
}

/** Throws when the size is not a positive integer pair or the buffer length does not match it. */
export function assertImage(image: RgbaImage): void {
  const { width, height, data } = image;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new RangeError(`Image size must be positive integers, got ${width}x${height}.`);
  }
  if (data.length !== width * height * 4) {
    throw new RangeError(`Pixel data length ${data.length} does not match ${width}x${height}x4 = ${width * height * 4}.`);
  }
}

export function cloneImage(image: RgbaImage): RgbaImage {
  return { width: image.width, height: image.height, data: new Uint8ClampedArray(image.data) };
}

/** A byte view over the pixels (no copy), exactly the bytes that `rgbaHash` covers. */
export function imageBytes(image: RgbaImage): Uint8Array {
  return new Uint8Array(image.data.buffer, image.data.byteOffset, image.data.byteLength);
}

/** Copies a rectangle out of an image. The box must lie fully inside it. */
export function cropImage(image: RgbaImage, box: Box): RgbaImage {
  const { x, y, w, h } = box;
  if (![x, y, w, h].every(Number.isInteger) || w < 1 || h < 1 || x < 0 || y < 0 || x + w > image.width || y + h > image.height) {
    throw new RangeError(`Box ${JSON.stringify(box)} is not a whole-pixel rectangle inside the ${image.width}x${image.height} image.`);
  }
  const out = createImage(w, h);
  for (let row = 0; row < h; row += 1) {
    const from = ((y + row) * image.width + x) * 4;
    out.data.set(image.data.subarray(from, from + w * 4), row * w * 4);
  }
  return out;
}

/** Overwrites the destination with the source at (dx, dy); parts outside the destination are skipped. */
export function pasteImage(target: RgbaImage, source: RgbaImage, dx: number, dy: number): void {
  const x0 = Math.max(0, dx);
  const x1 = Math.min(target.width, dx + source.width);
  if (x1 <= x0) return;
  for (let row = 0; row < source.height; row += 1) {
    const ty = dy + row;
    if (ty < 0 || ty >= target.height) continue;
    const from = (row * source.width + (x0 - dx)) * 4;
    target.data.set(source.data.subarray(from, from + (x1 - x0) * 4), (ty * target.width + x0) * 4);
  }
}
