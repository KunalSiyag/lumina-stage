import type { SheetLayout } from './sheet';
import { ExportError } from './types';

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
