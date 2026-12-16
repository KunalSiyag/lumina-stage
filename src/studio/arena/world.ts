/** Static level geometry in world pixels (y down). The viewport shows `width` x `height` at camera (0, 0). */

export interface ArenaPlatform {
  id: string;
  /** Left edge and top surface. */
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface ArenaSection {
  id: string;
  label: string;
  x0: number;
  x1: number;
}

export interface ArenaWorld {
  width: number;
  height: number;
  groundY: number;
  spawnX: number;
  platforms: ArenaPlatform[];
  sections: ArenaSection[];
}

export const ARENA_VIEW = { width: 960, height: 540 } as const;

export function createDefaultWorld(): ArenaWorld {
  return {
    width: ARENA_VIEW.width,
    height: ARENA_VIEW.height,
    groundY: 456,
    spawnX: ARENA_VIEW.width / 2,
    platforms: [],
    sections: [{ id: 'flat-ground', label: 'Flat ground', x0: 0, x1: ARENA_VIEW.width }],
  };
}
