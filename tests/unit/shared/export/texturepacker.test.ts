import { describe, expect, it } from 'vitest';
import { layoutSheet } from '../../../../src/shared/export/sheet';
import { texturePackerJson } from '../../../../src/shared/export/tpjson';
import { standardClips } from '../../../fixtures/sprite-fixture';
import { writeEvidence } from '../../../fixtures/evidence';

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}
interface FrameData {
  frame: Rect;
  rotated: boolean;
  trimmed: boolean;
  spriteSourceSize: Rect;
  sourceSize: { w: number; h: number };
  pivot: { x: number; y: number };
  anchor: { x: number; y: number };
}
interface Atlas {
  frames: Record<string, FrameData>;
  animations: Record<string, string[]>;
  meta: { image: string; scale: string; size: { w: number; h: number }; format: string; [k: string]: unknown };
}

/**
 * Test-only readers that follow what the two consumers' parsers read (research/export-formats.md section 3):
 * Phaser's JSONHash parser needs frame.x/y/w/h per key, and PixiJS v8's Spritesheet needs an object (not an array)
 * of frames, every animation name resolving to a frame key, meta.image and meta.scale, and reads only 'anchor'.
 */
function phaserHashAtlas(atlas: Atlas, texture: { w: number; h: number }): string[] {
  const names: string[] = [];
  if (Array.isArray(atlas.frames)) throw new Error('Phaser would take the array parser, not the hash parser.');
  for (const [name, data] of Object.entries(atlas.frames)) {
    const { x, y, w, h } = data.frame;
    expect(Number.isInteger(x) && Number.isInteger(y) && w > 0 && h > 0).toBe(true);
    expect(x >= 0 && y >= 0 && x + w <= texture.w && y + h <= texture.h).toBe(true);
    names.push(name);
  }
  return names;
}

function pixiSpritesheet(atlas: Atlas): { textures: string[]; animations: Record<string, string[]> } {
  if (Array.isArray(atlas.frames)) throw new Error('PixiJS v8 iterates Object.keys(frames); an array is not a Dict.');
  expect(typeof atlas.meta.image).toBe('string');
  expect(String(atlas.meta.scale)).toBe('1');
  const keys = Object.keys(atlas.frames);
  const animations: Record<string, string[]> = {};
  for (const [name, list] of Object.entries(atlas.animations)) {
    for (const key of list) expect(keys).toContain(key);
    animations[name] = [...list];
  }
  for (const data of Object.values(atlas.frames)) {
    // trimmed !== false makes PixiJS read sourceSize and spriteSourceSize, so both must be explicit and correct.
    expect(data.trimmed).toBe(false);
    expect(data.anchor).toEqual({ x: 0.5, y: 1 });
  }
  return { textures: keys, animations };
}

describe('TexturePacker hash JSON (VAL-EXPORT-002)', () => {
  const clips = standardClips();
  const layout = layoutSheet(clips, { columns: 4 });
  const text = texturePackerJson(layout, { image: 'hero.png' });
  const atlas = JSON.parse(text) as Atlas;

  it('writes a hash frames object holding idle_0..idle_3 and run_0..run_5 and nothing else', () => {
    const file = writeEvidence('hero.json', text);
    expect(Array.isArray(atlas.frames)).toBe(false);
    expect(Object.keys(atlas.frames)).toEqual([
      'idle_0', 'idle_1', 'idle_2', 'idle_3', 'run_0', 'run_1', 'run_2', 'run_3', 'run_4', 'run_5',
    ]);
    console.log('texturepacker json', file, Object.keys(atlas.frames).length, 'frames');
  });

  it('gives every frame an in-bounds rectangle, rotated false, trimmed false and untrimmed source sizes', () => {
    const names = phaserHashAtlas(atlas, { w: 256, h: 192 });
    expect(names).toHaveLength(10);
    names.forEach((name, i) => {
      const data = atlas.frames[name]!;
      expect(data.frame).toEqual({ x: (i % 4) * 64, y: Math.floor(i / 4) * 64, w: 64, h: 64 });
      expect(data.rotated).toBe(false);
      expect(data.trimmed).toBe(false);
      expect(data.spriteSourceSize).toEqual({ x: 0, y: 0, w: 64, h: 64 });
      expect(data.sourceSize).toEqual({ w: 64, h: 64 });
    });
  });

  it('sets pivot and anchor to the bottom centre on every frame', () => {
    for (const data of Object.values(atlas.frames)) {
      expect(data.pivot).toEqual({ x: 0.5, y: 1 });
      expect(data.anchor).toEqual({ x: 0.5, y: 1 });
    }
  });

  it('lists each animation as its ordered frame keys', () => {
    expect(atlas.animations).toEqual({
      idle: ['idle_0', 'idle_1', 'idle_2', 'idle_3'],
      run: ['run_0', 'run_1', 'run_2', 'run_3', 'run_4', 'run_5'],
    });
  });

  it('is accepted by the PixiJS v8 Spritesheet rules and names the sheet image, scale "1" and size', () => {
    const sheet = pixiSpritesheet(atlas);
    expect(sheet.textures).toHaveLength(10);
    expect(sheet.animations.run).toHaveLength(6);
    expect(atlas.meta.image).toBe('hero.png');
    expect(atlas.meta.scale).toBe('1');
    expect(atlas.meta.size).toEqual({ w: 256, h: 192 });
    expect(atlas.meta.format).toBe('RGBA8888');
  });

  it('claims no frame rate anywhere in the file', () => {
    expect(text).not.toMatch(/fps|framerate|frameRate|speed|duration/i);
  });

  it('is deterministic, parses back to the same value and ends with a newline', () => {
    expect(texturePackerJson(layout, { image: 'hero.png' })).toBe(text);
    expect(text.endsWith('\n')).toBe(true);
  });

  it('uses the image name it is given, and refuses an empty one', () => {
    const other = JSON.parse(texturePackerJson(layout, { image: 'my-hero.png' })) as Atlas;
    expect(other.meta.image).toBe('my-hero.png');
    expect(() => texturePackerJson(layout, { image: '' })).toThrow(/image/i);
  });
});
