import type { SheetLayout } from './sheet';
import { ATLAS_APP } from './tpjson';
import { assertImageName } from './validate';

export interface AsepriteOptions {
  image: string;
  /** `hash` (the default) keys frames by name; `array` lists them with a `filename`. */
  format?: 'hash' | 'array';
}

/** Whole milliseconds per frame. 12 fps is 83.33 ms and has to be rounded to 83; the format has no finer unit. */
export function frameDurationMs(fps: number): number {
  return Math.round(1000 / fps);
}

/**
 * Aseprite JSON for Phaser `load.aseprite` + `createFromAseprite`: frames are named by bare number ("0".."n", the only
 * names that loader can find), each frame carries its duration, and `meta.frameTags` holds only name, from, to, direction
 * and color. Phaser does not loop these by itself; the game passes `repeat: -1`.
 */
export function asepriteJson(layout: SheetLayout, options: AsepriteOptions): string {
  const image = assertImageName(options.image);
  const entries = layout.frames.map((cell) => ({
    frame: { x: cell.x, y: cell.y, w: cell.w, h: cell.h },
    rotated: false,
    trimmed: false,
    spriteSourceSize: { x: 0, y: 0, w: cell.w, h: cell.h },
    sourceSize: { w: cell.w, h: cell.h },
    duration: frameDurationMs(layout.clips[cell.clipIndex]!.fps),
  }));
  const frames =
    options.format === 'array'
      ? entries.map((entry, i) => ({ filename: String(i), ...entry }))
      : Object.fromEntries(entries.map((entry, i) => [String(i), entry]));
  const data = {
    frames,
    meta: {
      app: ATLAS_APP,
      version: '1.0',
      image,
      format: 'RGBA8888',
      size: { w: layout.width, h: layout.height },
      scale: '1',
      frameTags: layout.clips.map((clip) => ({ name: clip.name, from: clip.from, to: clip.to, direction: 'forward', color: '#000000ff' })),
      layers: [],
      slices: [],
    },
  };
  return `${JSON.stringify(data, null, 2)}\n`;
}
