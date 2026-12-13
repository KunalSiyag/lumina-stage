import { encode } from 'fast-png';
import { assertImage, type RgbaImage } from '../image/rgba';
import { ownBytes } from './validate';

/**
 * 8-bit RGBA PNG (colour type 6). Pixels are written as given, so the colour of fully transparent pixels
 * survives (a canvas round trip would premultiply it away).
 */
export function encodePng(image: RgbaImage): Uint8Array<ArrayBuffer> {
  assertImage(image);
  const bytes = encode({ width: image.width, height: image.height, data: image.data, depth: 8, channels: 4 }, { zlib: { level: 6 } });
  return ownBytes(bytes);
}
