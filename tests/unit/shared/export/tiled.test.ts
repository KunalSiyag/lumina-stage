import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CORNER_MASKS, BLOB_MASKS, type TilesetLayout, type TilesetManifest } from '../../../../src/shared/export/tileset-manifest';
import { encodePng } from '../../../../src/shared/export/png';
import { tiledTsj } from '../../../../src/shared/export/tiled';
import { ExportError } from '../../../../src/shared/export/types';
import { composeTileset } from '../../../../src/shared/pipeline/autotile';
import { writeEvidence } from '../../../fixtures/evidence';
import { readPng } from '../../../fixtures/synthetic';

interface WangEntry { tileid: number; wangid: number[] }
interface WangSet {
  name: string;
  type: string;
  tile: number;
  colors: Array<{ name: string; color: string; tile: number; probability: number }>;
  wangtiles: WangEntry[];
}
interface Tsj {
  type: string;
  name: string;
  image: string;
  imagewidth: number;
  imageheight: number;
  tilewidth: number;
  tileheight: number;
  tilecount: number;
  columns: number;
  margin: number;
  spacing: number;
  wangsets: WangSet[];
}

const demoDir = path.resolve(__dirname, '../../../../public/demo');
const COBBLE = readPng(path.join(demoDir, 'tile-cobble.png'));
const T = 32;
// Tiled's wangid order: [top, top-right, right, bottom-right, bottom, bottom-left, left, top-left]
const WANG_ORDER = [1, 2, 4, 8, 16, 32, 64, 128];
const EDGE_POSITIONS = [1, 4, 16, 64];

function expectedWangid(layout: TilesetLayout, mask: number): number[] {
  return WANG_ORDER.map((weight) => {
    if (layout === 'corner' && EDGE_POSITIONS.includes(weight)) return 0;
    return (mask & weight) !== 0 ? 1 : 2;
  });
}

function composedManifest(layout: TilesetLayout): { manifest: TilesetManifest; png: Uint8Array } {
  const composed = composeTileset(COBBLE, layout, { tileSize: T, image: `${layout}-32.png`, terrainName: `cobble-${layout}` });
  return { manifest: composed.manifest, png: encodePng(composed.sheet) };
}

describe('Tiled .tsj writer (VAL-TILES-005)', () => {
  for (const layout of ['corner', 'blob'] as const) {
    it(`describes the composed ${layout} sheet exactly`, () => {
      const { manifest, png } = composedManifest(layout);
      const sheetPath = writeEvidence(`${layout}-32.png`, png, 'lumina-m5-composer');
      const tsjPath = writeEvidence(`${layout}-32.tsj`, tiledTsj(manifest, { name: `cobble-${layout}` }), 'lumina-m5-composer');
      const tsj: Tsj = JSON.parse(fs.readFileSync(tsjPath, 'utf8'));

      expect(tsj.type).toBe('tileset');
      expect(tsj.image).toBe(`${layout}-32.png`);
      expect(fs.existsSync(path.join(path.dirname(tsjPath), tsj.image))).toBe(true);
      const decoded = readPng(sheetPath); // pngjs, independent of the fast-png writer
      expect(tsj.imagewidth).toBe(decoded.width);
      expect(tsj.imageheight).toBe(decoded.height);
      expect([tsj.tilewidth, tsj.tileheight]).toEqual([T, T]);
      expect(tsj.tilecount).toBe(layout === 'corner' ? 16 : 48);
      expect(tsj.columns).toBe(layout === 'corner' ? 4 : 8);
      expect(tsj.margin).toBe(0);
      expect(tsj.spacing).toBe(0);
      expect(tsj.name).toBe(`cobble-${layout}`);

      expect(tsj.wangsets).toHaveLength(1);
      const set = tsj.wangsets[0]!;
      expect(set.type).toBe(layout === 'corner' ? 'corner' : 'mixed');
      expect(set.tile).toBe(-1);
      const masks = layout === 'corner' ? CORNER_MASKS : BLOB_MASKS;
      expect(set.wangtiles).toHaveLength(masks.length);
      expect(set.colors).toHaveLength(2);
      for (const color of set.colors) {
        expect(color.tile).toBe(-1);
        expect(color.probability).toBe(1);
        expect(color.color).toMatch(/^#[0-9a-f]{6}$/);
      }

      const ids = set.wangtiles.map((entry) => entry.tileid);
      expect(new Set(ids).size).toBe(ids.length);
      for (const id of ids) expect(id).toBeGreaterThanOrEqual(0);
      for (const id of ids) expect(id).toBeLessThan(tsj.tilecount);
      const byId = new Map(manifest.tiles.map((tile) => [tile.index, tile]));
      for (const entry of set.wangtiles) {
        const mask = byId.get(entry.tileid)!.mask;
        expect(entry.wangid).toEqual(expectedWangid(layout, mask));
        expect(entry.wangid).toHaveLength(8);
        for (const value of entry.wangid) expect([0, 1, 2]).toContain(value);
      }
      if (layout === 'blob') {
        expect(ids).not.toContain(47); // the empty cell has no Wang entry
      } else {
        expect([...ids].sort((a, b) => a - b)).toEqual([...Array(16).keys()]);
      }
    });
  }

  it('writes the documented golden wangids for the extreme tiles', () => {
    const corner = composedManifest('corner').manifest;
    const cornerTsj: Tsj = JSON.parse(tiledTsj(corner));
    const cornerTiles = cornerTsj.wangsets[0]!.wangtiles;
    expect(cornerTiles.find((entry) => entry.tileid === 0)!.wangid).toEqual([0, 2, 0, 2, 0, 2, 0, 2]); // mask 0: no corner set
    expect(cornerTiles.find((entry) => entry.tileid === 15)!.wangid).toEqual([0, 1, 0, 1, 0, 1, 0, 1]); // mask 170: all corners
    const blob = composedManifest('blob').manifest;
    const blobTsj: Tsj = JSON.parse(tiledTsj(blob));
    const blobTiles = blobTsj.wangsets[0]!.wangtiles;
    expect(blobTiles.find((entry) => entry.tileid === 0)!.wangid).toEqual([2, 2, 2, 2, 2, 2, 2, 2]); // mask 0
    expect(blobTiles.find((entry) => entry.tileid === 46)!.wangid).toEqual([1, 1, 1, 1, 1, 1, 1, 1]); // mask 255
  });

  it('rejects non-sibling sheet names and broken manifests', () => {
    const good = composedManifest('corner').manifest;
    for (const image of ['res://corner.png', '/tmp/corner.png', '../corner.png', 'textures/corner.png', '']) {
      expect(() => tiledTsj({ ...good, image })).toThrow(ExportError);
    }
    const duplicated: TilesetManifest = { ...good, tiles: [...good.tiles, { ...good.tiles[0]!, index: good.tiles[0]!.index }] };
    expect(() => tiledTsj(duplicated)).toThrow(ExportError);
    const outOfRange: TilesetManifest = { ...good, tiles: [{ ...good.tiles[0]!, index: 16 }] };
    expect(() => tiledTsj(outOfRange)).toThrow(ExportError);
    const badAtlas: TilesetManifest = { ...good, tiles: [{ ...good.tiles[0]!, atlas: { x: 9, y: 0 } }] };
    expect(() => tiledTsj(badAtlas)).toThrow(ExportError);
  });
});
