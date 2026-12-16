import type { ArenaWorld } from './world';

/**
 * Side-view platformer physics in world pixels. The y axis points down (screen convention), so a
 * player's `y` is the world row its feet stand on and rising means `y` gets smaller.
 */
export const ARENA_PHYSICS = {
  /** Fixed simulation step (s); the engine accumulates real time and runs whole steps. */
  step: 1 / 120,
  runSpeed: 240,
  gravity: 2000,
  jumpSpeed: 760,
  maxFallSpeed: 1400,
  /** Half the collision body's width; it keeps the body inside the world walls. */
  halfWidth: 24,
} as const;

export type Facing = 'left' | 'right';
export type PlayerRole = 'idle' | 'run' | 'jump' | 'fall';

export interface PhysicsPlayer {
  x: number;
  /** Foot position: the world row the feet rest on when grounded. */
  y: number;
  vx: number;
  vy: number;
  grounded: boolean;
  facing: Facing;
}

export interface ArenaInput {
  left: boolean;
  right: boolean;
  /** A jump request for this step; it only takes effect while grounded. */
  jump: boolean;
}

export function emptyInput(): ArenaInput {
  return { left: false, right: false, jump: false };
}

export function createPlayer(world: ArenaWorld): PhysicsPlayer {
  return { x: world.spawnX, y: world.groundY, vx: 0, vy: 0, grounded: true, facing: 'right' };
}

export function playerRole(player: Pick<PhysicsPlayer, 'grounded' | 'vx' | 'vy'>): PlayerRole {
  if (player.grounded) return player.vx !== 0 ? 'run' : 'idle';
  return player.vy < 0 ? 'jump' : 'fall';
}

/**
 * The highest surface top crossed while moving from `fromY` down to `toY` at column `x`. Platforms are
 * one-way: they only catch feet coming from above, so jumping up through one is allowed.
 */
export function landingSurface(world: ArenaWorld, x: number, fromY: number, toY: number): number | null {
  let best: number | null = null;
  const consider = (top: number) => {
    if (fromY <= top && toY >= top && (best === null || top < best)) best = top;
  };
  consider(world.groundY);
  for (const platform of world.platforms) {
    if (x >= platform.x && x <= platform.x + platform.w) consider(platform.y);
  }
  return best;
}

/** One fixed step. Pure: returns a new player and never mutates its inputs. */
export function stepPlayer(player: PhysicsPlayer, input: ArenaInput, world: ArenaWorld, dt: number): PhysicsPlayer {
  const direction = (input.right ? 1 : 0) - (input.left ? 1 : 0);
  let vx = direction * ARENA_PHYSICS.runSpeed;
  const facing: Facing = direction > 0 ? 'right' : direction < 0 ? 'left' : player.facing;

  let vy = player.vy;
  if (input.jump && player.grounded) vy = -ARENA_PHYSICS.jumpSpeed;
  vy = Math.min(vy + ARENA_PHYSICS.gravity * dt, ARENA_PHYSICS.maxFallSpeed);

  let x = player.x + vx * dt;
  const minX = ARENA_PHYSICS.halfWidth;
  const maxX = world.width - ARENA_PHYSICS.halfWidth;
  if (x <= minX) {
    x = minX;
    if (vx < 0) vx = 0;
  } else if (x >= maxX) {
    x = maxX;
    if (vx > 0) vx = 0;
  }

  let y = player.y + vy * dt;
  let grounded = false;
  if (vy >= 0) {
    // Gravity is applied every step, so a standing player re-lands on its own surface each step;
    // walking past a platform's edge simply finds no surface and the fall begins.
    const top = landingSurface(world, x, player.y, y);
    if (top !== null) {
      y = top;
      vy = 0;
      grounded = true;
    }
  }
  return { x, y, vx, vy, grounded, facing };
}
