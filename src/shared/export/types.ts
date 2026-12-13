import type { RgbaImage } from '../image/rgba';

/** One named animation: its frames in play order, at `fps` frames per second. */
export interface ExportClip {
  name: string;
  fps: number;
  loop: boolean;
  frames: RgbaImage[];
}

/** Thrown for input an exporter cannot write (no frames, mixed sizes, unusable names). The `name` survives a worker round trip. */
export class ExportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ExportError';
  }
}
