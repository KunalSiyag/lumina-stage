export type TilesetLayout = 'corner' | 'blob';

export type TilesetTerrainColor = readonly [number, number, number, number];

export interface TilesetManifestTile {
  index: number;
  atlas: { x: number; y: number };
  mask: number;
}

export interface TilesetManifest {
  layout: TilesetLayout;
  tileSize: number;
  columns: number;
  rows: number;
  image: string;
  terrain: { name: string; color: TilesetTerrainColor };
  tiles: TilesetManifestTile[];
}

/** Neighbour weights of the 8-position mask: N=1, NE=2, E=4, SE=8, S=16, SW=32, W=64, NW=128. */
export const NEIGHBOUR_WEIGHTS = { N: 1, NE: 2, E: 4, SE: 8, S: 16, SW: 32, W: 64, NW: 128 } as const;

export const CORNER_MASKS = [
  0, 2, 8, 10,
  32, 34, 40, 42,
  128, 130, 136, 138,
  160, 162, 168, 170,
] as const;

export const BLOB_MASKS = [
  0, 1, 4, 5, 7, 16, 17, 20,
  21, 23, 28, 29, 31, 64, 65, 68,
  69, 71, 80, 81, 84, 85, 87, 92,
  93, 95, 112, 113, 116, 117, 119, 124,
  125, 127, 193, 197, 199, 209, 213, 215,
  221, 223, 241, 245, 247, 253, 255,
] as const;
