import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { decode as decodePng, encode as encodePng } from 'fast-png';
import { GIFEncoder, applyPalette, quantize } from 'gifenc';
import { openDB } from 'idb';
import { MaxRectsPacker } from 'maxrects-packer';
import UPNG from 'upng-js';

interface PackageJson {
  scripts: Record<string, string>;
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
}

const pkg = JSON.parse(
  readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
) as PackageJson;

describe('toolchain contract', () => {
  it('runs the node project without a DOM', () => {
    expect(typeof window).toBe('undefined');
  });

  it('pins every dependency to an exact version', () => {
    const all = { ...pkg.dependencies, ...pkg.devDependencies };
    const ranged = Object.entries(all).filter(([, v]) => !/^\d+\.\d+\.\d+$/.test(v));
    expect(ranged).toEqual([]);
    expect(pkg.devDependencies.typescript).toBe('6.0.3');
    expect(pkg.devDependencies['@vitejs/plugin-react']).toBe('5.2.0');
    expect(pkg.devDependencies.vite).toBe('6.4.6');
    expect(pkg.dependencies.three).toBe('0.170.0');
  });

  it('binds the dev and preview servers to 5190 and refuses another port', () => {
    for (const name of ['dev', 'preview']) {
      expect(pkg.scripts[name]).toContain('--port 5190');
      expect(pkg.scripts[name]).toContain('--strictPort');
    }
  });
});

describe('shared libraries resolve and run under vitest', () => {
  const rgba = new Uint8ClampedArray([
    255, 0, 0, 255, 0, 255, 0, 128,
    0, 0, 255, 0, 10, 20, 30, 255,
  ]);

  it('round-trips a ZIP with fflate', () => {
    const zip = zipSync({ 'a.txt': strToU8('hello') });
    expect(new TextDecoder().decode(unzipSync(zip)['a.txt'])).toBe('hello');
  });

  it('round-trips RGBA through fast-png', () => {
    const png = encodePng({ width: 2, height: 2, data: rgba, channels: 4, depth: 8 });
    const out = decodePng(png);
    expect(out.width).toBe(2);
    expect(Array.from(out.data)).toEqual(Array.from(rgba));
  });

  it('encodes a GIF89a with gifenc', () => {
    const palette = quantize(rgba, 4);
    const gif = GIFEncoder();
    gif.writeFrame(applyPalette(rgba, palette), 2, 2, { palette });
    gif.finish();
    expect(new TextDecoder().decode(gif.bytes().subarray(0, 6))).toBe('GIF89a');
  });

  it('encodes a two-frame APNG with upng-js', () => {
    const solid = (r: number, g: number, b: number) => {
      const frame = new Uint8Array(16 * 16 * 4);
      for (let i = 0; i < frame.length; i += 4) frame.set([r, g, b, 255], i);
      return frame.buffer;
    };
    const apng = UPNG.encode([solid(255, 0, 0), solid(0, 0, 255)], 16, 16, 0, [80, 160]);
    expect(UPNG.decode(apng).frames.map((f) => f.delay)).toEqual([80, 160]);
  });

  it('packs rectangles with maxrects-packer', () => {
    const packer = new MaxRectsPacker(64, 64, 0);
    packer.add(30, 30, 'a');
    packer.add(30, 30, 'b');
    expect(packer.bins).toHaveLength(1);
    expect(packer.bins[0]?.rects).toHaveLength(2);
  });

  it('stores binary values through idb on fake-indexeddb', async () => {
    const db = await openDB('smoke', 1, {
      upgrade(upgradeDb) {
        upgradeDb.createObjectStore('kv');
      },
    });
    await db.put('kv', new Uint8Array([1, 2, 3]), 'bytes');
    expect(Array.from((await db.get('kv', 'bytes')) as Uint8Array)).toEqual([1, 2, 3]);
    db.close();
  });
});
