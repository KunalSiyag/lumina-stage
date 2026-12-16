/** Static level geometry in world pixels (y down). The viewport shows ARENA_VIEW at the camera position. */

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
  /** Where "go to section" puts the player, standing on the ground. */
  spawnX: number;
}

export interface ArenaWorld {
  width: number;
  height: number;
  groundY: number;
  spawnX: number;
  platforms: ArenaPlatform[];
  sections: ArenaSection[];
}

export interface ArenaCamera {
  x: number;
  y: number;
}

export const ARENA_VIEW = { width: 960, height: 540 } as const;

/**
 * Screen-x band the player may move in before the camera follows. Once the player crosses an edge, the
 * camera moves exactly with the player, so the follow is deterministic and the sprite never leaves view.
 */
export const CAMERA_FOLLOW = { left: 400, right: 560 } as const;

const GROUND_Y = 456;

/**
 * Three marked test sections: flat ground around the spawn, a raised one-way platform 104 px up (a jump
 * peaks near 144 px), and a long flat run for camera follow. The camera-run markers sit 168 px up, out of
 * jump reach, so they only give the scrolling view a fixed world reference.
 */
export function createDefaultWorld(): ArenaWorld {
  const markers = [2880, 3456, 4032].map((x, index) => ({ id: `camera-marker-${index + 1}`, x, y: GROUND_Y - 168, w: 192, h: 16 }));
  return {
    width: 4800,
    height: ARENA_VIEW.height,
    groundY: GROUND_Y,
    spawnX: 480,
    platforms: [{ id: 'raised-platform', x: 1560, y: GROUND_Y - 104, w: 480, h: 24 }, ...markers],
    sections: [
      { id: 'flat-ground', label: 'Flat ground', x0: 0, x1: 1200, spawnX: 480 },
      { id: 'raised-platform', label: 'Raised platform', x0: 1200, x1: 2400, spawnX: 1320 },
      { id: 'camera-run', label: 'Camera run', x0: 2400, x1: 4800, spawnX: 2520 },
    ],
  };
}

export function sectionAt(world: ArenaWorld, x: number): ArenaSection | null {
  return world.sections.find((section) => x >= section.x0 && x < section.x1) ?? world.sections.find((section) => x === section.x1) ?? null;
}

function clampCameraX(x: number, world: ArenaWorld): number {
  return Math.min(Math.max(0, world.width - ARENA_VIEW.width), Math.max(0, x));
}

export function centerCamera(playerX: number, world: ArenaWorld): ArenaCamera {
  return { x: clampCameraX(playerX - ARENA_VIEW.width / 2, world), y: 0 };
}

export function followCamera(camera: ArenaCamera, playerX: number, world: ArenaWorld): ArenaCamera {
  let x = camera.x;
  if (playerX - x > CAMERA_FOLLOW.right) x = playerX - CAMERA_FOLLOW.right;
  else if (playerX - x < CAMERA_FOLLOW.left) x = playerX - CAMERA_FOLLOW.left;
  return { x: clampCameraX(x, world), y: 0 };
}
