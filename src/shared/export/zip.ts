import { zipSync, type Zippable } from 'fflate';
import { encodePng } from './png';
import { ExportError, type ExportClip } from './types';
import { assertClips, ownBytes } from './validate';

export interface ZipEntry {
  name: string;
  data: Uint8Array;
}

/** DOS time of 1980-01-01 00:00 built from local fields, which is how fflate reads it, so the archive is the same in every time zone. */
const FIXED_TIME = new Date(1980, 0, 1, 0, 0, 0);

// eslint-disable-next-line no-control-regex
const UNUSABLE_ENTRY = /[\\/:\u0000-\u001f]/;

/**
 * A flat archive of stored (not deflated) files in the given order. The entries are PNGs that are already compressed, and
 * the same input always yields the same bytes.
 */
export function zipEntries(entries: readonly ZipEntry[]): Uint8Array<ArrayBuffer> {
  if (entries.length === 0) throw new ExportError('A zip needs at least one entry.');
  const files: Zippable = {};
  for (const entry of entries) {
    if (entry.name.trim() === '' || entry.name === '.' || entry.name === '..' || UNUSABLE_ENTRY.test(entry.name)) {
      throw new ExportError(`Zip entry name ${JSON.stringify(entry.name)} is not a plain file name.`);
    }
    if (Object.hasOwn(files, entry.name)) throw new ExportError(`Duplicate zip entry name ${JSON.stringify(entry.name)}.`);
    files[entry.name] = [entry.data, { level: 0, mtime: FIXED_TIME }];
  }
  return ownBytes(zipSync(files));
}

/** One `<clip>_<n>.png` per frame, the same names the atlas JSON uses (plus the extension). */
export function zipClipFrames(clips: readonly ExportClip[]): Uint8Array<ArrayBuffer> {
  assertClips(clips);
  return zipEntries(clips.flatMap((clip) => clip.frames.map((frame, n) => ({ name: `${clip.name}_${n}.png`, data: encodePng(frame) }))));
}
