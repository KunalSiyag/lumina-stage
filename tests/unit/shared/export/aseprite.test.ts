import { describe, expect, it } from 'vitest';
import { asepriteJson } from '../../../../src/shared/export/aseprite';
import { layoutSheet } from '../../../../src/shared/export/sheet';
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
  duration: number;
}
interface Tag {
  name: string;
  from: number;
  to: number;
  direction: string;
  color: string;
}
interface AsepriteHash {
  frames: Record<string, FrameData>;
  meta: { image: string; size: { w: number; h: number }; scale: string; frameTags: Tag[] };
}
interface AsepriteArray {
  frames: (FrameData & { filename: string })[];
  meta: AsepriteHash['meta'];
}

describe('Aseprite JSON (VAL-EXPORT-003)', () => {
  const clips = standardClips();
  const layout = layoutSheet(clips, { columns: 4 });
  const text = asepriteJson(layout, { image: 'hero.png' });
  const data = JSON.parse(text) as AsepriteHash;

  it('names frames "0" through "9" as the keys of a hash', () => {
    const file = writeEvidence('hero-aseprite.json', text);
    expect(Array.isArray(data.frames)).toBe(false);
    expect(Object.keys(data.frames).sort((a, b) => Number(a) - Number(b))).toEqual(['0', '1', '2', '3', '4', '5', '6', '7', '8', '9']);
    console.log('aseprite json', file);
  });

  it('gives every frame an in-bounds rectangle on the 256x192 sheet', () => {
    for (let i = 0; i < 10; i += 1) {
      const frame = data.frames[String(i)]!;
      expect(frame.frame).toEqual({ x: (i % 4) * 64, y: Math.floor(i / 4) * 64, w: 64, h: 64 });
      const { x, y, w, h } = frame.frame;
      expect(x >= 0 && y >= 0 && x + w <= data.meta.size.w && y + h <= data.meta.size.h).toBe(true);
      expect(frame.rotated).toBe(false);
      expect(frame.trimmed).toBe(false);
      expect(frame.sourceSize).toEqual({ w: 64, h: 64 });
      expect(frame.spriteSourceSize).toEqual({ x: 0, y: 0, w: 64, h: 64 });
    }
    expect(data.meta.size).toEqual({ w: 256, h: 192 });
    expect(data.meta.image).toBe('hero.png');
    expect(data.meta.scale).toBe('1');
  });

  it('stores integer millisecond durations: idle 125 ms, run 83 ms (12 fps rounded)', () => {
    const durations = Array.from({ length: 10 }, (_, i) => data.frames[String(i)]!.duration);
    expect(durations).toEqual([125, 125, 125, 125, 83, 83, 83, 83, 83, 83]);
    for (const value of durations) expect(Number.isInteger(value)).toBe(true);
  });

  it('writes tags idle 0-3 and run 4-9 with only name, from, to, direction and color', () => {
    expect(data.meta.frameTags).toEqual([
      { name: 'idle', from: 0, to: 3, direction: 'forward', color: '#000000ff' },
      { name: 'run', from: 4, to: 9, direction: 'forward', color: '#000000ff' },
    ]);
    for (const tag of data.meta.frameTags) {
      expect(Object.keys(tag).sort()).toEqual(['color', 'direction', 'from', 'name', 'to']);
    }
  });

  it('tags cover frames 0-9 exactly once, in order, with counts matching the clips', () => {
    const covered: number[] = [];
    data.meta.frameTags.forEach((tag, t) => {
      expect(tag.to - tag.from + 1).toBe(clips[t]!.frames.length);
      for (let i = tag.from; i <= tag.to; i += 1) covered.push(i);
    });
    expect(covered).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it('survives a simulation of Phaser createFromAseprite: frames[i.toString()] for every tag frame', () => {
    const animations: Record<string, { key: string; duration: number }[]> = {};
    for (const tag of data.meta.frameTags) {
      animations[tag.name] = [];
      for (let i = tag.from; i <= tag.to; i += 1) {
        const frame = data.frames[i.toString()];
        expect(frame, 'frame ' + i).toBeDefined();
        animations[tag.name]!.push({ key: i.toString(), duration: frame!.duration });
      }
    }
    const total = (name: string): number => animations[name]!.reduce((n, f) => n + f.duration, 0);
    expect(total('idle')).toBe(500);
    expect(total('run')).toBe(498);
  });

  it('can write the array representation with the same numeric names', () => {
    const array = JSON.parse(asepriteJson(layout, { image: 'hero.png', format: 'array' })) as AsepriteArray;
    expect(Array.isArray(array.frames)).toBe(true);
    expect(array.frames.map((f) => f.filename)).toEqual(['0', '1', '2', '3', '4', '5', '6', '7', '8', '9']);
    expect(array.frames.map((f) => f.duration)).toEqual([125, 125, 125, 125, 83, 83, 83, 83, 83, 83]);
    expect(array.meta.frameTags).toEqual(data.meta.frameTags);
  });

  it('keeps tag ranges global when clips have different lengths and a one-frame clip', () => {
    const odd = [
      { ...clips[0]!, name: 'a', frames: clips[0]!.frames.slice(0, 3), fps: 10 },
      { ...clips[0]!, name: 'b', frames: clips[1]!.frames.slice(0, 1), fps: 24 },
      { ...clips[1]!, name: 'c', frames: clips[1]!.frames.slice(1, 3), fps: 1 },
    ];
    const result = JSON.parse(asepriteJson(layoutSheet(odd, { columns: 3 }), { image: 'x.png' })) as AsepriteHash;
    expect(result.meta.frameTags.map((t) => [t.name, t.from, t.to])).toEqual([['a', 0, 2], ['b', 3, 3], ['c', 4, 5]]);
    expect(Object.values(result.frames).map((f) => f.duration)).toEqual([100, 100, 100, 42, 1000, 1000]);
  });

  it('is deterministic and refuses an empty image name', () => {
    expect(asepriteJson(layout, { image: 'hero.png' })).toBe(text);
    expect(() => asepriteJson(layout, { image: ' ' })).toThrow(/image/i);
  });
});
