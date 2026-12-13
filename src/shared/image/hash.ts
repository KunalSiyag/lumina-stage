import { assertImage, imageBytes, type RgbaImage } from './rgba';

/**
 * Lower-case hex SHA-256 of exactly the width*height*4 raw RGBA bytes. The size is not part of the
 * hash, so keep it next to the hash (asset `meta.w`/`meta.h`). Needs `crypto.subtle` (https or localhost).
 */
export async function rgbaHash(image: RgbaImage): Promise<string> {
  assertImage(image);
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error('SHA-256 hashing needs a secure context (https or localhost).');
  const digest = await subtle.digest('SHA-256', imageBytes(image) as Uint8Array<ArrayBuffer>);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}
