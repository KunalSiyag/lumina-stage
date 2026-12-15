import { describe, expect, it } from 'vitest';
import { tileSetTres } from '../../../../src/shared/export/godot';
import type { TilesetManifest } from '../../../../src/shared/export/tileset-manifest';
import { GODOT_BIT_NAMES, GODOT_BIT_WEIGHTS, standardTilesetManifest } from '../../../fixtures/tileset-fixture';

function expectedGolden(manifest: TilesetManifest): string {
  const lines = [
    '[gd_resource type="TileSet" format=3]',
    '',
    `[ext_resource type="Texture2D" path="${manifest.image}" id="1_tiles"]`,
    '',
    '[sub_resource type="TileSetAtlasSource" id="atlas_0"]',
    'texture = ExtResource("1_tiles")',
    `texture_region_size = Vector2i(${manifest.tileSize}, ${manifest.tileSize})`,
  ];
  for (const tile of manifest.tiles) {
    const prefix = `${tile.atlas.x}:${tile.atlas.y}/0`;
    lines.push(`${prefix} = 0`, `${prefix}/terrain_set = 0`, `${prefix}/terrain = 0`);
    for (const name of GODOT_BIT_NAMES) {
      if (manifest.layout === 'corner' && !name.endsWith('_corner')) continue;
      if (tile.mask & GODOT_BIT_WEIGHTS[name]) lines.push(`${prefix}/terrains_peering_bit/${name} = 0`);
    }
  }
  const color = manifest.terrain.color.join(', ');
  lines.push(
    '',
    '[resource]',
    `tile_size = Vector2i(${manifest.tileSize}, ${manifest.tileSize})`,
    `terrain_set_0/mode = ${manifest.layout === 'blob' ? 0 : 1}`,
    `terrain_set_0/terrain_0/name = ${JSON.stringify(manifest.terrain.name)}`,
    `terrain_set_0/terrain_0/color = Color(${color})`,
    'sources/0 = SubResource("atlas_0")',
    '',
  );
  return lines.join('\n');
}

describe('Godot TileSet writer', () => {
  it('writes the complete 16-tile corner-mode golden without side bits', () => {
    const manifest = standardTilesetManifest('corner');
    const text = tileSetTres(manifest);
    expect(text).toBe(expectedGolden(manifest));
    expect(text).toContain('terrain_set_0/mode = 1');
    expect(text.match(/^\d+:\d+\/0 = 0$/gm)).toHaveLength(16);
    expect(text).not.toMatch(/terrains_peering_bit\/(?!.*_corner)/);
    expect(text).not.toContain('= -1');
    expect(text).not.toContain('load_steps');
    expect(text).not.toContain('uid=');
  });

  it('writes the complete 47-tile blob-mode golden with set bits only', () => {
    const manifest = standardTilesetManifest('blob');
    const text = tileSetTres(manifest);
    expect(text).toBe(expectedGolden(manifest));
    expect(text).toContain('terrain_set_0/mode = 0');
    expect(text.match(/^\d+:\d+\/0 = 0$/gm)).toHaveLength(47);
    expect(text).toContain('0:0/0 = 0\n0:0/0/terrain_set = 0\n0:0/0/terrain = 0\n1:0/0 = 0');
    expect(text).toContain('4:0/0/terrains_peering_bit/right_side = 0');
    expect(text).toContain('4:0/0/terrains_peering_bit/top_side = 0');
    expect(text).toContain('4:0/0/terrains_peering_bit/top_right_corner = 0');
    expect(text).not.toContain('7:5/0 = 0');
    expect(text).not.toContain('= -1');
  });

  it('requires a bundle-relative sibling atlas image', () => {
    for (const image of ['res://corner.png', '/tmp/corner.png', '../corner.png', 'textures/corner.png', '']) {
      const manifest = { ...standardTilesetManifest('corner'), image };
      expect(() => tileSetTres(manifest)).toThrow(/sibling file name/i);
    }
  });
});
