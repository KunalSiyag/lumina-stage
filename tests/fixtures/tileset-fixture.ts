import { BLOB_MASKS, CORNER_MASKS, type TilesetLayout, type TilesetManifest } from '../../src/shared/export/tileset-manifest';

export const GODOT_BIT_NAMES = [
  'right_side',
  'bottom_right_corner',
  'bottom_side',
  'bottom_left_corner',
  'left_side',
  'top_left_corner',
  'top_side',
  'top_right_corner',
] as const;

export const GODOT_BIT_WEIGHTS = {
  top_side: 1,
  top_right_corner: 2,
  right_side: 4,
  bottom_right_corner: 8,
  bottom_side: 16,
  bottom_left_corner: 32,
  left_side: 64,
  top_left_corner: 128,
} as const;

export function standardTilesetManifest(layout: TilesetLayout): TilesetManifest {
  const masks = layout === 'corner' ? CORNER_MASKS : BLOB_MASKS;
  const columns = layout === 'corner' ? 4 : 8;
  return {
    layout,
    tileSize: 32,
    columns,
    rows: layout === 'corner' ? 4 : 6,
    image: `${layout}.png`,
    terrain: { name: 'terrain', color: [0.2, 0.7, 0.3, 1] },
    tiles: masks.map((mask, index) => ({
      index,
      atlas: { x: index % columns, y: Math.floor(index / columns) },
      mask,
    })),
  };
}

export function godotCheckManifest(manifest: TilesetManifest, texturePath: string) {
  const validNames = GODOT_BIT_NAMES.filter((name) => manifest.layout === 'blob' || name.endsWith('_corner'));
  return {
    source_count: 1,
    tile_size: [manifest.tileSize, manifest.tileSize],
    texture_region_size: [manifest.tileSize, manifest.tileSize],
    texture_path: texturePath,
    texture_size: [manifest.columns * manifest.tileSize, manifest.rows * manifest.tileSize],
    terrain_set_count: 1,
    terrain_mode: manifest.layout === 'blob' ? 0 : 1,
    terrain_count: 1,
    terrain_name: manifest.terrain.name,
    terrain_color: manifest.terrain.color,
    tiles: manifest.tiles.map((tile) => ({
      mask: tile.mask,
      atlas: [tile.atlas.x, tile.atlas.y],
      region: [tile.atlas.x * manifest.tileSize, tile.atlas.y * manifest.tileSize, manifest.tileSize, manifest.tileSize],
      terrain_set: 0,
      terrain: 0,
      peering: Object.fromEntries(validNames.map((name) => [name, tile.mask & GODOT_BIT_WEIGHTS[name] ? 0 : -1])),
    })),
  };
}
