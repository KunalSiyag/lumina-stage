import { unzipSync } from 'fflate';
import { PNG } from 'pngjs';
import { describe, expect, it } from 'vitest';
import { safeFileStem, runExport } from '../../../../src/shared/export/files';
import type { ExportRequest } from '../../../../src/shared/export/files';
import { parseApng } from '../../../fixtures/apng-decode';
import { parseGif } from '../../../fixtures/gif-decode';
import { standardClips } from '../../../fixtures/sprite-fixture';

describe('runExport, the single entry point the downloads and the worker call', () => {
  const clips = standardClips();
  const run = clips[1]!;

  it('produces the six artifacts with names, types and signatures', () => {
    const sheet = runExport({ kind: 'sheet', clips, baseName: 'hero' });
    expect([sheet.name, sheet.mime]).toEqual(['hero.png', 'image/png']);
    expect(PNG.sync.read(Buffer.from(sheet.bytes)).width).toBe(256);

    const tp = runExport({ kind: 'texturepacker', clips, baseName: 'hero' });
    expect([tp.name, tp.mime]).toEqual(['hero.json', 'application/json']);
    const atlas = JSON.parse(new TextDecoder().decode(tp.bytes)) as { meta: { image: string }; frames: Record<string, unknown> };
    expect(atlas.meta.image).toBe('hero.png');
    expect(Object.keys(atlas.frames)).toHaveLength(10);

    const ase = runExport({ kind: 'aseprite', clips, baseName: 'hero' });
    expect([ase.name, ase.mime]).toEqual(['hero-aseprite.json', 'application/json']);
    const aseJson = JSON.parse(new TextDecoder().decode(ase.bytes)) as { meta: { image: string; frameTags: unknown[] } };
    expect(aseJson.meta.image).toBe('hero.png');
    expect(aseJson.meta.frameTags).toHaveLength(2);

    const zip = runExport({ kind: 'zip', clips, baseName: 'hero' });
    expect([zip.name, zip.mime]).toEqual(['hero-frames.zip', 'application/zip']);
    expect(Object.keys(unzipSync(zip.bytes))).toHaveLength(10);

    const gif = runExport({ kind: 'gif', clip: run, baseName: 'hero' });
    expect([gif.name, gif.mime]).toEqual(['hero-run.gif', 'image/gif']);
    const gifInfo = parseGif(gif.bytes);
    expect(gifInfo.imageCount).toBe(6);
    expect(gifInfo.frames.every((f) => f.delayCs === 8)).toBe(true);

    const apng = runExport({ kind: 'apng', clip: run, baseName: 'hero' });
    expect([apng.name, apng.mime]).toEqual(['hero-run.png', 'image/apng']);
    expect(parseApng(apng.bytes).frames).toHaveLength(6);
  });

  it('packages exactly six import-first Godot files with sibling resources and matching sheets', () => {
    const bundle = runExport({ kind: 'godot', clips, baseName: 'hero', columns: 4 });
    expect([bundle.name, bundle.mime]).toEqual(['hero-godot.zip', 'application/zip']);
    const entries = unzipSync(bundle.bytes);
    expect(Object.keys(entries)).toEqual([
      'hero.png',
      'hero_n.png',
      'hero.tres',
      'hero_canvas.tres',
      'hero_lit.tres',
      'README.txt',
    ]);
    for (const bytes of Object.values(entries)) expect(bytes.byteLength).toBeGreaterThan(0);

    const color = PNG.sync.read(Buffer.from(entries['hero.png']!));
    const normal = PNG.sync.read(Buffer.from(entries['hero_n.png']!));
    expect([normal.width, normal.height]).toEqual([color.width, color.height]);

    const readme = new TextDecoder().decode(entries['README.txt']);
    expect(readme).toMatch(/copy all six files/i);
    expect(readme).toMatch(/focus|open/i);
    expect(readme).toMatch(/import.*before.*load|before.*load.*import/is);
    for (const name of ['hero.tres', 'hero_canvas.tres', 'hero_lit.tres']) {
      const text = new TextDecoder().decode(entries[name]);
      for (const match of text.matchAll(/path="([^"]+)"/g)) {
        expect(Object.hasOwn(entries, match[1]!), `${name} references ${match[1]}`).toBe(true);
      }
    }
  });

  it('honours the column count for the sheet and both JSON files', () => {
    const sheet = runExport({ kind: 'sheet', clips, baseName: 'hero', columns: 5 });
    expect(PNG.sync.read(Buffer.from(sheet.bytes)).width).toBe(320);
    const tp = JSON.parse(new TextDecoder().decode(runExport({ kind: 'texturepacker', clips, baseName: 'hero', columns: 5 }).bytes)) as {
      meta: { size: { w: number; h: number } };
    };
    expect(tp.meta.size).toEqual({ w: 320, h: 128 });
  });

  it('uses the clip fps and loop flag for GIF and APNG', () => {
    const once = { ...run, loop: false, fps: 10 };
    expect(parseGif(runExport({ kind: 'gif', clip: once, baseName: 'x' }).bytes)).toMatchObject({ loopCount: null });
    const apng = parseApng(runExport({ kind: 'apng', clip: once, baseName: 'x' }).bytes);
    expect(apng.numPlays).toBe(1);
    expect(apng.frames[0]).toMatchObject({ delayNum: 1, delayDen: 10 });
  });

  it('returns bytes that own their whole buffer, so a worker can transfer them', () => {
    const kinds: ExportRequest[] = [
      { kind: 'sheet', clips, baseName: 'a' },
      { kind: 'texturepacker', clips, baseName: 'a' },
      { kind: 'aseprite', clips, baseName: 'a' },
      { kind: 'zip', clips, baseName: 'a' },
      { kind: 'gif', clip: run, baseName: 'a' },
      { kind: 'apng', clip: run, baseName: 'a' },
    ];
    for (const request of kinds) {
      const { bytes } = runExport(request);
      expect(bytes.byteOffset, request.kind).toBe(0);
      expect(bytes.byteLength, request.kind).toBe(bytes.buffer.byteLength);
      expect(bytes.byteLength).toBeGreaterThan(0);
    }
  });

  it('makes file names safe', () => {
    expect(safeFileStem('hero')).toBe('hero');
    expect(safeFileStem('My Hero: v2/final?')).toBe('My Hero- v2-final-');
    expect(safeFileStem('  ..  ')).toBe('sprite');
    expect(safeFileStem('')).toBe('sprite');
    expect(safeFileStem('...hidden')).toBe('hidden');
    expect(runExport({ kind: 'gif', clip: { ...run, name: 'run cycle' }, baseName: 'a/b' }).name).toBe('a-b-run cycle.gif');
  });

  it('rejects an unknown kind and invalid clips with a named error', () => {
    expect(() => runExport({ kind: 'webp', clips, baseName: 'x' } as unknown as ExportRequest)).toThrow(/unknown export kind/i);
    try {
      runExport({ kind: 'sheet', clips: [], baseName: 'x' });
      expect.unreachable();
    } catch (error) {
      expect((error as Error).name).toBe('ExportError');
    }
  });
});
