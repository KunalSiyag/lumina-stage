import 'fake-indexeddb/auto';
import { PNG } from 'pngjs';
import {
  createClip,
  createSpriteProject,
  newAssetId,
  type AssetInput,
  type SpriteProject,
} from '../../../../src/shared/store';

/** A real PNG whose pixels depend on `seed`, so different seeds give different bytes. */
export function pngBlob(width: number, height: number, seed = 0): Blob {
  const png = new PNG({ width, height });
  for (let i = 0; i < width * height; i += 1) {
    png.data[i * 4] = (i * 7 + seed * 31) % 256;
    png.data[i * 4 + 1] = (i * 3 + seed * 17) % 256;
    png.data[i * 4 + 2] = (seed * 53) % 256;
    png.data[i * 4 + 3] = i % 5 === 0 ? 0 : 255 - ((i + seed) % 90);
  }
  return new Blob([PNG.sync.write(png) as Uint8Array<ArrayBuffer>], { type: 'image/png' });
}

export async function bytesOf(blob: Blob): Promise<number[]> {
  return [...new Uint8Array(await blob.arrayBuffer())];
}

export interface BuiltProject {
  project: SpriteProject;
  assets: AssetInput[];
  anchor: AssetInput;
  strip: AssetInput;
  frames: AssetInput[];
}

/** A sprite project with an anchor, one 4-frame clip with a strip, and a second 1-frame clip. */
export function buildProject(name = 'Fox', seed = 1): BuiltProject {
  const anchor: AssetInput = { id: newAssetId(), kind: 'anchor', blob: pngBlob(24, 32, seed), meta: { w: 24, h: 32 } };
  const strip: AssetInput = { id: newAssetId(), kind: 'strip', blob: pngBlob(64, 16, seed + 1), meta: { w: 64, h: 16 } };
  const frames: AssetInput[] = Array.from({ length: 5 }, (_, i) => ({
    id: newAssetId(),
    kind: 'frame' as const,
    blob: pngBlob(32, 48, seed + 10 + i),
    meta: { w: 32, h: 48, rgbaHash: `hash-${seed}-${i}` },
  }));
  const walk = createClip({
    name: 'walk',
    stripAssetId: strip.id,
    requestedCount: 4,
    boxes: [
      { x: 0, y: 0, w: 14, h: 16 },
      { x: 16, y: 0, w: 14, h: 16 },
      { x: 32, y: 0, w: 14, h: 16 },
      { x: 48, y: 0, w: 14, h: 16 },
    ],
    manualBoxes: [
      { x: 33, y: 1, w: 13, h: 15 },
      { x: 1, y: 0, w: 13, h: 16 },
    ],
    frameAssetIds: frames.slice(0, 4).map((frame) => frame.id),
    fps: 12,
  });
  const jump = createClip({ name: 'jump', requestedCount: 1, frameAssetIds: [frames[4]!.id], fps: 6, loop: false });
  const project = createSpriteProject({
    name,
    thumbnail: pngBlob(16, 16, seed + 99),
    anchorAssetId: anchor.id,
    clips: [walk, jump],
    alignment: {
      cell: { w: 48, h: 64 },
      pivot: { x: 0.4, y: 0.9 },
      horizontal: 'alpha-centroid',
      scaleReference: 'max',
      padding: 2,
      baselineOffset: -3,
    },
    preview: { fps: 8, loop: false, activeClipId: walk.id },
    settings: { note: 'kept', nested: { n: [1, 2, 3] } },
  });
  return { project, assets: [anchor, strip, ...frames], anchor, strip, frames };
}
