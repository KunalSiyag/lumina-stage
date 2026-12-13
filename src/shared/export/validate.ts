import { assertImage, type RgbaImage } from '../image/rgba';
import { ExportError, type ExportClip } from './types';

export const MAX_FPS = 60;

/** Frame rates above 60 cannot be shown by a GIF (2 cs minimum) and are not meaningful for sprites. */
export function assertFps(fps: number): void {
  if (typeof fps !== 'number' || !Number.isFinite(fps) || fps <= 0 || fps > MAX_FPS) {
    throw new ExportError(`The fps must be a number above 0 and at most ${MAX_FPS}, got ${String(fps)}.`);
  }
}

/** At least one frame, every frame well formed, and all frames the same size. Returns that size. */
export function assertFrames(frames: readonly RgbaImage[]): { width: number; height: number } {
  if (!Array.isArray(frames) || frames.length === 0) throw new ExportError('There are no frames to export.');
  for (const frame of frames) assertImage(frame);
  const { width, height } = frames[0]!;
  frames.forEach((frame, index) => {
    if (frame.width !== width || frame.height !== height) {
      throw new ExportError(`All frames must be the same size: frame ${index} is ${frame.width}x${frame.height} but frame 0 is ${width}x${height}.`);
    }
  });
  return { width, height };
}

/** Clip names end up inside file and entry names, so they cannot hold path separators, drive colons or control characters. */
export function assertClipName(name: string): void {
  // eslint-disable-next-line no-control-regex
  const unusable = typeof name !== 'string' || name.trim() === '' || name === '.' || name === '..' || /[\\/:\u0000-\u001f]/.test(name);
  if (unusable) throw new ExportError(`Clip name ${JSON.stringify(name)} cannot be used: it must be non-empty and free of / \\ : and control characters.`);
}

export function assertImageName(image: string): string {
  if (typeof image !== 'string' || image.trim() === '') throw new ExportError('The image file name for the atlas is empty.');
  return image;
}

export function assertClips(clips: readonly ExportClip[]): void {
  if (!Array.isArray(clips) || clips.length === 0) throw new ExportError('Export needs at least one clip.');
  const seen = new Set<string>();
  const all: RgbaImage[] = [];
  for (const clip of clips) {
    assertClipName(clip.name);
    if (seen.has(clip.name)) throw new ExportError(`Duplicate clip name ${JSON.stringify(clip.name)}.`);
    seen.add(clip.name);
    assertFps(clip.fps);
    if (!Array.isArray(clip.frames) || clip.frames.length === 0) throw new ExportError(`Clip ${JSON.stringify(clip.name)} has no frames.`);
    all.push(...clip.frames);
  }
  assertFrames(all);
}

/** Copies into a buffer the typed array owns outright, which is what a worker needs to transfer it. */
export function ownBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  if (bytes.byteOffset === 0 && bytes.buffer instanceof ArrayBuffer && bytes.byteLength === bytes.buffer.byteLength) return bytes as Uint8Array<ArrayBuffer>;
  return bytes.slice();
}
