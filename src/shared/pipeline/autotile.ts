import {
  BLOB_MASKS,
  CORNER_MASKS,
  NEIGHBOUR_WEIGHTS,
  type TilesetLayout,
  type TilesetManifest,
  type TilesetTerrainColor,
} from '../export/tileset-manifest';
import { assertImage, createImage, type RgbaImage } from '../image/rgba';

export { NEIGHBOUR_WEIGHTS } from '../export/tileset-manifest';

const { N, NE, E, SE, S, SW, W, NW } = NEIGHBOUR_WEIGHTS;

export const DEFAULT_TERRAIN_COLOR: TilesetTerrainColor = [0.45, 0.4, 0.35, 1];

function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

function smooth01(t: number): number {
  return t * t * (3 - 2 * t);
}

/**
 * Box-downsamples a material to exactly size x size, so one tile holds one period of the
 * seamless texture and every tile of a composed set shares the same phase.
 */
export function boxDownsample(image: RgbaImage, size: number): RgbaImage {
  assertImage(image);
  if (!Number.isInteger(size) || size < 1) {
    throw new RangeError(`The tile size must be a positive integer, got ${String(size)}.`);
  }
  if (image.width % size !== 0 || image.height % size !== 0) {
    throw new RangeError(`A ${size}px tile needs material dimensions that divide by it, got ${image.width}x${image.height}.`);
  }
  const fx = image.width / size;
  const fy = image.height / size;
  const out = createImage(size, size);
  const inv = 1 / (fx * fy);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      for (let dy = 0; dy < fy; dy += 1) {
        const row = (y * fy + dy) * image.width;
        for (let dx = 0; dx < fx; dx += 1) {
          const i = (row + x * fx + dx) * 4;
          r += image.data[i]!;
          g += image.data[i + 1]!;
          b += image.data[i + 2]!;
        }
      }
      const o = (y * size + x) * 4;
      out.data[o] = r * inv;
      out.data[o + 1] = g * inv;
      out.data[o + 2] = b * inv;
      out.data[o + 3] = 255;
    }
  }
  return out;
}

/**
 * The second (base) terrain derived from the material: base = 0.5*(0.45*F) + 0.5*(0.35*mean(F))
 * per channel, the same texture dimmed so both terrains share one phase.
 */
export function deriveBaseTerrain(tile: RgbaImage): RgbaImage {
  assertImage(tile);
  const out = createImage(tile.width, tile.height);
  const pixels = tile.width * tile.height;
  const mean: [number, number, number] = [0, 0, 0];
  for (let i = 0; i < tile.data.length; i += 4) {
    mean[0] += tile.data[i]!;
    mean[1] += tile.data[i + 1]!;
    mean[2] += tile.data[i + 2]!;
  }
  for (let c = 0; c < 3; c += 1) mean[c]! /= pixels;
  for (let i = 0; i < tile.data.length; i += 4) {
    for (let c = 0; c < 3; c += 1) out.data[i + c] = 0.225 * tile.data[i + c]! + 0.175 * mean[c]!;
    out.data[i + 3] = 255;
  }
  return out;
}

/**
 * Coverage of one corner-layout tile: bilinear interpolation of the four corner bits (NW, NE,
 * SW, SE vertices), antialiased around the 0.5 iso-line with a soft edge of about 1.5 px.
 */
export function cornerCoverageAt(mask: number, x: number, y: number, tileSize: number): number {
  const u = (x + 0.5) / tileSize;
  const v = (y + 0.5) / tileSize;
  const tl = (mask & NW) !== 0 ? 1 : 0;
  const tr = (mask & NE) !== 0 ? 1 : 0;
  const bl = (mask & SW) !== 0 ? 1 : 0;
  const br = (mask & SE) !== 0 ? 1 : 0;
  const value = (1 - v) * ((1 - u) * tl + u * tr) + v * ((1 - u) * bl + u * br);
  const half = 0.75 / tileSize;
  return smooth01(clamp01((value - (0.5 - half)) / (2 * half)));
}

/**
 * Coverage of one blob-layout tile: a smooth step of the distance to the nearest outside cell
 * around the border thickness d = tileSize/8. Outside is every neighbouring cell that is not
 * terrain; an unset corner bit whose two adjacent edge bits are set contributes the diagonal
 * cell, which is what makes the profile along a shared edge identical on both tiles of a
 * compatible pair.
 */
export function blobCoverageAt(mask: number, x: number, y: number, tileSize: number): number {
  const px = x + 0.5;
  const py = y + 0.5;
  let best = Infinity;
  const consider = (dx: number, dy: number) => {
    const dist = Math.sqrt(dx * dx + dy * dy);
    if (dist < best) best = dist;
  };
  if ((mask & N) === 0) consider(0, py);
  if ((mask & S) === 0) consider(0, tileSize - py);
  if ((mask & W) === 0) consider(px, 0);
  if ((mask & E) === 0) consider(tileSize - px, 0);
  const diagonal = (corner: number, first: number, second: number, dx: number, dy: number) => {
    if ((mask & corner) === 0 && (mask & first) !== 0 && (mask & second) !== 0) consider(dx, dy);
  };
  diagonal(NE, N, E, tileSize - px, py);
  diagonal(SE, E, S, tileSize - px, tileSize - py);
  diagonal(SW, S, W, px, tileSize - py);
  diagonal(NW, W, N, px, py);
  const t = best === Infinity ? 1 : clamp01(best / (tileSize / 8));
  return smooth01(t);
}

export interface ComposeTilesOptions {
  /** Tile edge length in pixels: 32, 64 or 128. */
  tileSize: number;
  /** File name of the composed sheet, shared by the manifest and both tile writers. */
  image: string;
  terrainName?: string;
  terrainColor?: TilesetTerrainColor;
}

export interface ComposedTileset {
  layout: TilesetLayout;
  tileSize: number;
  sheet: RgbaImage;
  manifest: TilesetManifest;
}

function assertSheetName(value: string): string {
  // eslint-disable-next-line no-control-regex
  if (typeof value !== 'string' || value.trim() === '' || value === '.' || value === '..' || /[\\/:*?"<>|\u0000-\u001f]/.test(value)) {
    throw new RangeError(`The sheet file name ${JSON.stringify(value)} must be a plain sibling file name.`);
  }
  return value;
}

/**
 * Composes one autotile sheet from a seamless material: the canonical 16 corner masks on a 4x4
 * sheet or the canonical 47 blob masks on an 8x6 sheet (cell 47 stays empty and undeclared),
 * every tile base + (F - base) * coverage of the one shared period.
 */
export function composeTileset(material: RgbaImage, layout: TilesetLayout, options: ComposeTilesOptions): ComposedTileset {
  assertImage(material);
  if (layout !== 'corner' && layout !== 'blob') {
    throw new RangeError(`Unknown autotile layout ${JSON.stringify(layout)}.`);
  }
  const size = options.tileSize;
  if (!Number.isInteger(size) || size < 1) {
    throw new RangeError(`The tile size must be a positive integer, got ${String(size)}.`);
  }
  const image = assertSheetName(options.image);
  const period = boxDownsample(material, size);
  const base = deriveBaseTerrain(period);
  const masks: readonly number[] = layout === 'corner' ? CORNER_MASKS : BLOB_MASKS;
  const columns = layout === 'corner' ? 4 : 8;
  const rows = layout === 'corner' ? 4 : 6;
  const sheet = createImage(columns * size, rows * size);
  for (let index = 0; index < masks.length; index += 1) {
    const mask = masks[index]!;
    const ox = (index % columns) * size;
    const oy = Math.floor(index / columns) * size;
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        const coverage = layout === 'corner' ? cornerCoverageAt(mask, x, y, size) : blobCoverageAt(mask, x, y, size);
        const fi = (y * size + x) * 4;
        const si = ((oy + y) * sheet.width + ox + x) * 4;
        for (let c = 0; c < 3; c += 1) {
          const from = base.data[fi + c]!;
          sheet.data[si + c] = from + (period.data[fi + c]! - from) * coverage;
        }
        sheet.data[si + 3] = 255;
      }
    }
  }
  const manifest: TilesetManifest = {
    layout,
    tileSize: size,
    columns,
    rows,
    image,
    terrain: { name: options.terrainName ?? 'terrain', color: options.terrainColor ?? DEFAULT_TERRAIN_COLOR },
    tiles: masks.map((mask, index) => ({ index, atlas: { x: index % columns, y: Math.floor(index / columns) }, mask })),
  };
  return { layout, tileSize: size, sheet, manifest };
}

/**
 * Every canonical compatible pair of a layout on one axis, as ordered mask pairs. Corner:
 * horizontal when A.NE = B.NW and A.SE = B.SW, vertical when A.SW = B.NW and A.SE = B.NE
 * (64 pairs each). Blob: horizontal when A.E and B.W are set with A.NE = B.NW = A.N AND B.N
 * and A.SE = B.SW = A.S AND B.S; vertical when A.S and B.N are set with A.SE = B.NE = A.E
 * AND B.E and A.SW = B.NW = A.W AND B.W.
 */
export function canonicalPairs(layout: TilesetLayout, axis: 'horizontal' | 'vertical'): Array<[number, number]> {
  const masks: readonly number[] = layout === 'corner' ? CORNER_MASKS : BLOB_MASKS;
  const pairs: Array<[number, number]> = [];
  for (const a of masks) {
    for (const b of masks) {
      if (isCompatible(layout, axis, a, b)) pairs.push([a, b]);
    }
  }
  return pairs;
}

function isCompatible(layout: TilesetLayout, axis: 'horizontal' | 'vertical', a: number, b: number): boolean {
  const has = (mask: number, weight: number) => (mask & weight) !== 0;
  if (layout === 'corner') {
    return axis === 'horizontal'
      ? has(a, NE) === has(b, NW) && has(a, SE) === has(b, SW)
      : has(a, SW) === has(b, NW) && has(a, SE) === has(b, NE);
  }
  if (axis === 'horizontal') {
    if (!has(a, E) || !has(b, W)) return false;
    const north = has(a, N) && has(b, N);
    const south = has(a, S) && has(b, S);
    return has(a, NE) === north && has(b, NW) === north && has(a, SE) === south && has(b, SW) === south;
  }
  if (!has(a, S) || !has(b, N)) return false;
  const east = has(a, E) && has(b, E);
  const west = has(a, W) && has(b, W);
  return has(a, SE) === east && has(b, NE) === east && has(a, SW) === west && has(b, NW) === west;
}
