export const THUMBNAIL_MAX_EDGE = 256;

/**
 * Scales an image down so its longest edge is at most `maxEdge` (never up) and encodes a PNG, which
 * keeps the sprite's transparency. Needs a browser: it uses `createImageBitmap` and a canvas.
 */
export async function createThumbnail(source: Blob, maxEdge: number = THUMBNAIL_MAX_EDGE): Promise<Blob> {
  const bitmap = await createImageBitmap(source);
  try {
    const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('A 2D canvas is not available to build the thumbnail.');
    context.imageSmoothingQuality = 'high';
    context.drawImage(bitmap, 0, 0, width, height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!blob || blob.size === 0) throw new Error('The thumbnail could not be encoded.');
    return blob;
  } finally {
    bitmap.close();
  }
}
