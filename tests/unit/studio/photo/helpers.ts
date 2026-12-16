import fs from 'node:fs';
import path from 'node:path';
import { vi } from 'vitest';

const demoDir = path.resolve(__dirname, '../../../../public/demo');

export const KNIGHT_BORDER_RGB: readonly [number, number, number] = [195, 195, 194];

/** The committed solid-background photo fixture bytes (public/demo/photo-knight.png). */
export function knightPhotoBytes(): Uint8Array<ArrayBuffer> {
  return new Uint8Array(fs.readFileSync(path.join(demoDir, 'photo-knight.png')));
}

/** A full-body figure on transparency: a source with usable alpha that must skip the chroma path. */
export function anchorFigureBytes(): Uint8Array<ArrayBuffer> {
  return new Uint8Array(fs.readFileSync(path.resolve(__dirname, '../../../fixtures/upload/anchor-figure.png')));
}

export function knightPhotoFile(name = 'photo-knight.png'): File {
  return new File([knightPhotoBytes()], name, { type: 'image/png' });
}

export function anchorFigureFile(): File {
  return new File([anchorFigureBytes()], 'anchor-figure.png', { type: 'image/png' });
}

/**
 * Serves the demo manifest plus every demo PNG from `public/demo` and rejects any other URL, so a
 * keyless photo flow that reaches for anything else (Google included) fails loudly.
 */
export function stubPhotoFetch(): { urls: string[] } {
  const urls: string[] = [];
  const fetchMock = vi.fn((input: string | URL | Request): Promise<Response> => {
    const url = String(input);
    urls.push(url);
    const match = /^demo\/([a-z0-9-]+\.(?:png|json))$/.exec(url);
    if (!match) return Promise.reject(new Error(`Unexpected request in a keyless photo test: ${url}`));
    const file = path.join(demoDir, match[1]!);
    if (!fs.existsSync(file)) return Promise.resolve(new Response('missing', { status: 404 }));
    const type = file.endsWith('.json') ? 'application/json' : 'image/png';
    return Promise.resolve(new Response(new Uint8Array(fs.readFileSync(file)), { status: 200, headers: { 'content-type': type } }));
  });
  vi.stubGlobal('fetch', fetchMock);
  return { urls };
}

export interface CapturedDownload {
  name: string;
  blob: Blob;
}

/**
 * Intercepts Blob URL creation and the hidden anchor click so jsdom tests can observe the exact
 * bytes and filenames `triggerFileDownload` hands to the browser's download manager.
 */
export function installDownloadCapture(): CapturedDownload[] {
  const captured: CapturedDownload[] = [];
  const byUrl = new Map<string, Blob>();
  let seq = 0;
  vi.spyOn(URL, 'createObjectURL').mockImplementation((obj: Blob | MediaSource): string => {
    const url = `blob:photo-test-${++seq}`;
    if (obj instanceof Blob) byUrl.set(url, obj);
    return url;
  });
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    const blob = byUrl.get(this.href);
    if (blob) captured.push({ name: this.download, blob });
  });
  return captured;
}

/** First index at which two byte arrays differ, or -1 when they are identical. */
export function firstByteDiff(a: ArrayLike<number>, b: ArrayLike<number>): number {
  const length = Math.min(a.length, b.length);
  for (let i = 0; i < length; i += 1) if (a[i] !== b[i]) return i;
  return a.length === b.length ? -1 : length;
}
