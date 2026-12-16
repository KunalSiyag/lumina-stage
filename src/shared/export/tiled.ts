import type { TilesetLayout, TilesetManifest } from './tileset-manifest';
import { ExportError } from './types';

export interface TiledTsjOptions {
  /** Tileset name; defaults to the manifest terrain name. */
  name?: string;
  /** Wang set name; defaults to the manifest terrain name. */
  wangSetName?: string;
  /** Hex colour of the base terrain; defaults to 40 percent of the material colour. */
  baseColor?: string;
}

// Tiled's wangid order: [top, top-right, right, bottom-right, bottom, bottom-left, left, top-left]
const WANG_ORDER = [1, 2, 4, 8, 16, 32, 64, 128] as const;
const CORNER_POSITIONS = new Set([2, 8, 32, 128]);

function hexColor(rgb: readonly [number, number, number]): string {
  const part = (value: number) =>
    Math.round(Math.max(0, Math.min(1, value)) * 255)
      .toString(16)
      .padStart(2, '0');
  return `#${part(rgb[0])}${part(rgb[1])}${part(rgb[2])}`;
}

function wangIdFor(layout: TilesetLayout, mask: number): number[] {
  return WANG_ORDER.map((weight) => {
    // Corner sets only mark corner positions; blob (mixed) sets mark every position.
    if (layout === 'corner' && !CORNER_POSITIONS.has(weight)) return 0;
    return (mask & weight) !== 0 ? 1 : 2;
  });
}

function validate(manifest: TilesetManifest): number {
  // eslint-disable-next-line no-control-regex
  if (typeof manifest.image !== 'string' || manifest.image.trim() === '' || manifest.image === '.' || manifest.image === '..' || /[\\/:*?"<>|\u0000-\u001f]/.test(manifest.image)) {
    throw new ExportError(`The Tiled sheet reference ${JSON.stringify(manifest.image)} must be a sibling file name.`);
  }
  if (manifest.layout !== 'corner' && manifest.layout !== 'blob') {
    throw new ExportError(`Unknown tileset layout ${JSON.stringify(manifest.layout)}.`);
  }
  for (const value of [manifest.tileSize, manifest.columns, manifest.rows]) {
    if (!Number.isInteger(value) || value < 1) throw new ExportError(`Tileset size and grid must be positive integers.`);
  }
  const tilecount = manifest.columns * manifest.rows;
  const seen = new Set<number>();
  for (const tile of manifest.tiles) {
    if (!Number.isInteger(tile.index) || tile.index < 0 || tile.index >= tilecount) {
      throw new ExportError(`Tile id ${String(tile.index)} is outside the ${tilecount}-cell sheet.`);
    }
    if (seen.has(tile.index)) throw new ExportError(`Duplicate tile id ${String(tile.index)}.`);
    seen.add(tile.index);
    if (tile.atlas.x < 0 || tile.atlas.x >= manifest.columns || tile.atlas.y < 0 || tile.atlas.y >= manifest.rows) {
      throw new ExportError(`Atlas cell ${tile.atlas.x}:${tile.atlas.y} is outside the ${manifest.columns}x${manifest.rows} grid.`);
    }
  }
  return tilecount;
}

/**
 * One Tiled JSON tileset with exactly one Wang set: `corner` with 16 entries for the corner
 * layout, `mixed` with 47 entries for the blob layout. Colour 1 is the material terrain and
 * colour 2 the base terrain; every wangid is the same mask the composer used.
 */
export function tiledTsj(manifest: TilesetManifest, options: TiledTsjOptions = {}): string {
  const tilecount = validate(manifest);
  const [r, g, b] = manifest.terrain.color;
  const colors = [
    { name: manifest.terrain.name, color: hexColor([r, g, b]), tile: -1, probability: 1 },
    { name: `${manifest.terrain.name} base`, color: options.baseColor ?? hexColor([0.4 * r, 0.4 * g, 0.4 * b]), tile: -1, probability: 1 },
  ];
  const tsj = {
    type: 'tileset',
    version: '1.10',
    tiledversion: '1.11.2',
    name: options.name ?? manifest.terrain.name,
    image: manifest.image,
    imagewidth: manifest.columns * manifest.tileSize,
    imageheight: manifest.rows * manifest.tileSize,
    tilewidth: manifest.tileSize,
    tileheight: manifest.tileSize,
    tilecount,
    columns: manifest.columns,
    margin: 0,
    spacing: 0,
    wangsets: [
      {
        name: options.wangSetName ?? manifest.terrain.name,
        type: manifest.layout === 'corner' ? 'corner' : 'mixed',
        tile: -1,
        colors,
        wangtiles: manifest.tiles.map((tile) => ({ tileid: tile.index, wangid: wangIdFor(manifest.layout, tile.mask) })),
      },
    ],
  };
  return `${JSON.stringify(tsj, null, 2)}\n`;
}
