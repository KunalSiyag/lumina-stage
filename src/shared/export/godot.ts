import { inflateNormalMap } from '../pipeline/normals';
import { encodePng } from './png';
import { encodeSheet, type SheetLayout } from './sheet';
import type { TilesetManifest } from './tileset-manifest';
import { ExportError, type ExportClip } from './types';
import { zipEntries } from './zip';

export interface SpriteFramesOptions {
  /** Sibling color-sheet PNG, for example `hero.png`. */
  image: string;
}

export interface LitSpriteFramesOptions {
  /** Sibling CanvasTexture resource, for example `hero_canvas.tres`. */
  canvasTexture: string;
}

export interface CanvasTextureOptions {
  /** Sibling color-sheet PNG. */
  diffuse: string;
  /** Sibling normal-sheet PNG with the same dimensions and grid as the color sheet. */
  normal: string;
}

function quoted(value: string): string {
  return JSON.stringify(value);
}

function siblingFileName(value: string): string {
  // eslint-disable-next-line no-control-regex
  if (typeof value !== 'string' || value.trim() === '' || value === '.' || value === '..' || /[\\/:\u0000-\u001f]/.test(value)) {
    throw new ExportError(`Godot resource path ${JSON.stringify(value)} must be a bundle-relative sibling file name.`);
  }
  return value;
}

function numberLiteral(value: number): string {
  return Number.isInteger(value) ? `${value}.0` : String(value);
}

function writeSpriteFrames(layout: SheetLayout, texturePath: string, textureType: 'Texture2D' | 'CanvasTexture'): string {
  siblingFileName(texturePath);
  const sections = [
    '[gd_resource type="SpriteFrames" format=3]',
    `[ext_resource type="${textureType}" path=${quoted(texturePath)} id="1_sheet"]`,
  ];

  for (const frame of layout.frames) {
    sections.push(`[sub_resource type="AtlasTexture" id=${quoted(frame.name)}]\natlas = ExtResource("1_sheet")\nregion = Rect2(${frame.x}, ${frame.y}, ${frame.w}, ${frame.h})`);
  }

  const animations = layout.clips.map((clip) => {
    const frames = layout.frames.slice(clip.from, clip.to + 1).map((frame) => `"duration": 1.0,\n"texture": SubResource(${quoted(frame.name)})`).join('\n}, {\n');
    return `"frames": [{\n${frames}\n}],\n"loop": ${clip.loop},\n"name": &${quoted(clip.name)},\n"speed": ${numberLiteral(clip.fps)}`;
  }).join('\n}, {\n');
  sections.push(`[resource]\nanimations = [{\n${animations}\n}]`);
  return `${sections.join('\n\n')}\n`;
}

/** A Godot 4 SpriteFrames resource whose AtlasTextures address the uniform sheet's global frames. */
export function spriteFramesTres(layout: SheetLayout, options: SpriteFramesOptions): string {
  return writeSpriteFrames(layout, options.image, 'Texture2D');
}

/** The same animation data as `spriteFramesTres`, with every AtlasTexture bound to a lit CanvasTexture. */
export function litSpriteFramesTres(layout: SheetLayout, options: LitSpriteFramesOptions): string {
  return writeSpriteFrames(layout, options.canvasTexture, 'CanvasTexture');
}

/** A Godot 4 CanvasTexture that binds matching color and normal sheets for 2D lighting. */
export function canvasTextureTres(options: CanvasTextureOptions): string {
  const diffuse = siblingFileName(options.diffuse);
  const normal = siblingFileName(options.normal);
  return `[gd_resource type="CanvasTexture" format=3]\n\n[ext_resource type="Texture2D" path=${quoted(diffuse)} id="1_diffuse"]\n[ext_resource type="Texture2D" path=${quoted(normal)} id="2_normal"]\n\n[resource]\ndiffuse_texture = ExtResource("1_diffuse")\nnormal_texture = ExtResource("2_normal")\n`;
}

export interface GodotSpriteBundleOptions {
  /** Safe file stem shared by the five generated resource files. */
  baseName: string;
  columns?: number;
}

export const GODOT_BUNDLE_README = `Godot 4 sprite bundle

Copy all six files into the same folder in your Godot project. Open or focus the Godot editor and wait for it to import both PNG files before you load the .tres resources or run a script that uses them. Do not load the resources before that import finishes.

<name>.tres contains the unlit SpriteFrames animations. <name>_lit.tres contains the same animations lit through <name>_canvas.tres, which binds the color sheet to <name>_n.png. The normal sheet uses the OpenGL Y+ convention and is generated locally by silhouette inflation.

All resource paths are relative to this folder, so the files must stay together.
`;

/** A flat six-file Godot package with a deterministic OpenGL Y+ normal sheet. */
export function godotSpriteBundle(
  clips: readonly ExportClip[],
  options: GodotSpriteBundleOptions,
): Uint8Array<ArrayBuffer> {
  const stem = siblingFileName(options.baseName);
  const colorName = `${stem}.png`;
  const normalName = `${stem}_n.png`;
  const canvasName = `${stem}_canvas.tres`;
  const { png, image, layout } = encodeSheet(clips, { columns: options.columns });
  const normal = inflateNormalMap(image);
  const encoder = new TextEncoder();
  return zipEntries([
    { name: colorName, data: png },
    { name: normalName, data: encodePng(normal) },
    { name: `${stem}.tres`, data: encoder.encode(spriteFramesTres(layout, { image: colorName })) },
    { name: canvasName, data: encoder.encode(canvasTextureTres({ diffuse: colorName, normal: normalName })) },
    { name: `${stem}_lit.tres`, data: encoder.encode(litSpriteFramesTres(layout, { canvasTexture: canvasName })) },
    { name: 'README.txt', data: encoder.encode(GODOT_BUNDLE_README) },
  ]);
}

const TERRAIN_BITS = [
  ['right_side', 4],
  ['bottom_right_corner', 8],
  ['bottom_side', 16],
  ['bottom_left_corner', 32],
  ['left_side', 64],
  ['top_left_corner', 128],
  ['top_side', 1],
  ['top_right_corner', 2],
] as const;

/** A Godot 4 TileSet with one atlas, one terrain set, and one terrain. */
export function tileSetTres(manifest: TilesetManifest): string {
  const image = siblingFileName(manifest.image);
  const lines = [
    '[gd_resource type="TileSet" format=3]',
    '',
    `[ext_resource type="Texture2D" path=${quoted(image)} id="1_tiles"]`,
    '',
    '[sub_resource type="TileSetAtlasSource" id="atlas_0"]',
    'texture = ExtResource("1_tiles")',
    `texture_region_size = Vector2i(${manifest.tileSize}, ${manifest.tileSize})`,
  ];
  for (const tile of manifest.tiles) {
    const prefix = `${tile.atlas.x}:${tile.atlas.y}/0`;
    lines.push(`${prefix} = 0`, `${prefix}/terrain_set = 0`, `${prefix}/terrain = 0`);
    for (const [name, weight] of TERRAIN_BITS) {
      if (manifest.layout === 'corner' && !name.endsWith('_corner')) continue;
      if (tile.mask & weight) lines.push(`${prefix}/terrains_peering_bit/${name} = 0`);
    }
  }
  lines.push(
    '',
    '[resource]',
    `tile_size = Vector2i(${manifest.tileSize}, ${manifest.tileSize})`,
    `terrain_set_0/mode = ${manifest.layout === 'blob' ? 0 : 1}`,
    `terrain_set_0/terrain_0/name = ${quoted(manifest.terrain.name)}`,
    `terrain_set_0/terrain_0/color = Color(${manifest.terrain.color.join(', ')})`,
    'sources/0 = SubResource("atlas_0")',
    '',
  );
  return lines.join('\n');
}
