import { asepriteJson } from './aseprite';
import { encodeApng } from './apng';
import { encodeGif } from './gif';
import { godotSpriteBundle } from './godot';
import { encodeSheet, layoutSheet } from './sheet';
import { texturePackerJson } from './tpjson';
import { ExportError, type ExportClip } from './types';
import { ownBytes } from './validate';
import { zipClipFrames } from './zip';

/** A finished download: the file name to save under, its MIME type, and bytes that own their whole buffer. */
export interface ExportFile {
  name: string;
  mime: string;
  bytes: Uint8Array<ArrayBuffer>;
}

export interface ClipsRequest {
  kind: 'sheet' | 'texturepacker' | 'aseprite' | 'zip' | 'godot';
  clips: ExportClip[];
  /** Used as the file name stem; unsafe characters are replaced. */
  baseName: string;
  /** Sheet columns for `sheet`, `texturepacker`, `aseprite`, and `godot` (default 4). */
  columns?: number;
}

export interface ClipRequest {
  kind: 'gif' | 'apng';
  clip: ExportClip;
  baseName: string;
}

export type ExportRequest = ClipsRequest | ClipRequest;
export type ExportKind = ExportRequest['kind'];

/** A name that is safe in a download: no separators, drive colons or control characters, no leading dots, never empty. */
export function safeFileStem(name: string): string {
  // eslint-disable-next-line no-control-regex
  const cleaned = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').trim().replace(/^\.+/, '').replace(/[. ]+$/, '');
  return cleaned === '' ? 'sprite' : cleaned;
}

const encoder = new TextEncoder();

function textFile(name: string, mime: string, text: string): ExportFile {
  return { name, mime, bytes: ownBytes(encoder.encode(text)) };
}

/**
 * The one entry point for every download, on the main thread or inside the export worker. Throws `ExportError` for clips
 * that cannot be written.
 */
export function runExport(request: ExportRequest): ExportFile {
  const stem = safeFileStem(request.baseName);
  switch (request.kind) {
    case 'sheet':
      return { name: `${stem}.png`, mime: 'image/png', bytes: encodeSheet(request.clips, { columns: request.columns }).png };
    case 'texturepacker':
      return textFile(`${stem}.json`, 'application/json', texturePackerJson(layoutSheet(request.clips, { columns: request.columns }), { image: `${stem}.png` }));
    case 'aseprite':
      return textFile(`${stem}-aseprite.json`, 'application/json', asepriteJson(layoutSheet(request.clips, { columns: request.columns }), { image: `${stem}.png` }));
    case 'zip':
      return { name: `${stem}-frames.zip`, mime: 'application/zip', bytes: zipClipFrames(request.clips) };
    case 'godot':
      return {
        name: `${stem}-godot.zip`,
        mime: 'application/zip',
        bytes: godotSpriteBundle(request.clips, { baseName: stem, columns: request.columns }),
      };
    case 'gif':
      return {
        name: `${stem}-${safeFileStem(request.clip.name)}.gif`,
        mime: 'image/gif',
        bytes: encodeGif(request.clip.frames, { fps: request.clip.fps, loop: request.clip.loop }),
      };
    case 'apng':
      return {
        name: `${stem}-${safeFileStem(request.clip.name)}.png`,
        mime: 'image/apng',
        bytes: encodeApng(request.clip.frames, { fps: request.clip.fps, loop: request.clip.loop }),
      };
    default:
      throw new ExportError(`Unknown export kind "${String((request as { kind?: unknown }).kind)}".`);
  }
}
