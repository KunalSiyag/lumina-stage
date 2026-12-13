import type { SheetLayout } from './sheet';
import { assertImageName } from './validate';

export const ATLAS_APP = 'https://github.com/KunalSiyag/lumina-stage';

export interface AtlasOptions {
  /** File name of the sheet PNG, relative to the JSON. */
  image: string;
}

const rect = (x: number, y: number, w: number, h: number): { x: number; y: number; w: number; h: number } => ({ x, y, w, h });

/**
 * TexturePacker "JSON (Hash)" for Phaser `load.atlas` and PixiJS v8 `Spritesheet`. Hash form only (PixiJS rejects
 * an array). Both `pivot` and `anchor` hold the bottom centre because each engine reads a different key. The format
 * has no frame rate, so none is written.
 */
export function texturePackerJson(layout: SheetLayout, options: AtlasOptions): string {
  const image = assertImageName(options.image);
  const frames: Record<string, unknown> = {};
  for (const cell of layout.frames) {
    frames[cell.name] = {
      frame: rect(cell.x, cell.y, cell.w, cell.h),
      rotated: false,
      trimmed: false,
      spriteSourceSize: rect(0, 0, cell.w, cell.h),
      sourceSize: { w: cell.w, h: cell.h },
      pivot: { x: 0.5, y: 1 },
      anchor: { x: 0.5, y: 1 },
    };
  }
  const animations = Object.fromEntries(layout.clips.map((clip) => [clip.name, layout.frames.slice(clip.from, clip.to + 1).map((cell) => cell.name)]));
  const atlas = {
    frames,
    animations,
    meta: { app: ATLAS_APP, version: '1.0', image, format: 'RGBA8888', size: { w: layout.width, h: layout.height }, scale: '1' },
  };
  return `${JSON.stringify(atlas, null, 2)}\n`;
}
