import fs from 'node:fs';
import path from 'node:path';
import { vi, type Mock } from 'vitest';
import { pngBytes } from '../../../fixtures/synthetic';

const demoDir = path.resolve(__dirname, '../../../../public/demo');
const setsDir = path.resolve(__dirname, '../../../../public/sets');

/** Deterministic synthetic colour stand-in for a stage set's JPEG (jsdom cannot decode JPEG). */
function syntheticStageColor(setId: string, width: number, height: number): Uint8Array {
  const data = new Uint8ClampedArray(width * height * 4);
  let seed = [...setId].reduce((acc, char) => acc + char.charCodeAt(0), 0);
  for (let y = 0; y < height; y += 1) {
    seed = (seed * 48271) % 2147483647;
    const r = (seed % 191) + 32;
    const g = ((y * 255) / height) | 0;
    const b = ((seed >> 8) % 221) + 17;
    for (let x = 0; x < width; x += 1) {
      const p = (y * width + x) * 4;
      data[p] = (r + x) % 256;
      data[p + 1] = g;
      data[p + 2] = b;
      data[p + 3] = 255;
    }
  }
  return pngBytes({ width, height, data });
}

/**
 * Serves everything the Parallax Diorama needs keyless: the demo manifest and meadow pair from
 * `public/demo`, the stage sets manifest and real depth maps from `public/sets`, and a synthetic
 * PNG wherever a stage colour JPEG is requested (jsdom has no JPEG decoder). Any other URL is
 * rejected loudly, so a generation or upload request fails the test.
 */
export function stubParallaxFetch(): { fetchMock: Mock<(input: string | URL | Request) => Promise<Response>>; urls: string[] } {
  const urls: string[] = [];
  const colors = new Map<string, Uint8Array>();
  const fetchMock = vi.fn((input: string | URL | Request): Promise<Response> => {
    const url = String(input);
    urls.push(url);

    const demo = /^demo\/([a-z0-9-]+\.(?:png|json))$/.exec(url);
    if (demo) {
      const file = path.join(demoDir, demo[1]!);
      if (!fs.existsSync(file)) return Promise.resolve(new Response('missing', { status: 404 }));
      const type = file.endsWith('.json') ? 'application/json' : 'image/png';
      return Promise.resolve(new Response(new Uint8Array(fs.readFileSync(file)), { status: 200, headers: { 'content-type': type } }));
    }

    if (url === 'sets/manifest.json') {
      return Promise.resolve(
        new Response(new Uint8Array(fs.readFileSync(path.join(setsDir, 'manifest.json'))), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
    }

    const stage = /^sets\/([a-z0-9-]+)\/(color\.jpg|depth\.png)$/.exec(url);
    if (stage) {
      const [, setId, file] = stage;
      if (file === 'depth.png') {
        const depth = path.join(setsDir, setId!, file);
        if (!fs.existsSync(depth)) return Promise.resolve(new Response('missing', { status: 404 }));
        return Promise.resolve(new Response(new Uint8Array(fs.readFileSync(depth)), { status: 200, headers: { 'content-type': 'image/png' } }));
      }
      const cached = colors.get(setId!) ?? syntheticStageColor(setId!, 1280, 720);
      colors.set(setId!, cached);
      return Promise.resolve(new Response(new Uint8Array(cached), { status: 200, headers: { 'content-type': 'image/jpeg' } }));
    }

    return Promise.reject(new Error(`Unexpected request in a keyless parallax test: ${url}`));
  });
  vi.stubGlobal('fetch', fetchMock);
  return { fetchMock, urls };
}
