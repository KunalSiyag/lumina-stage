import { describe, expect, it } from 'vitest';
import {
  ARENA_PHYSICS,
  createPlayer,
  emptyInput,
  playerRole,
  stepPlayer,
  type ArenaInput,
  type PhysicsPlayer,
} from '../../../../src/studio/arena/physics';
import { createDefaultWorld } from '../../../../src/studio/arena/world';

const world = createDefaultWorld();
const DT = ARENA_PHYSICS.step;

function run(player: PhysicsPlayer, input: Partial<ArenaInput>, seconds: number): PhysicsPlayer {
  let current = player;
  const steps = Math.round(seconds / DT);
  for (let i = 0; i < steps; i += 1) current = stepPlayer(current, { ...emptyInput(), ...input }, world, DT);
  return current;
}

describe('arena physics', () => {
  it('spawns standing on the flat ground, idle and facing right', () => {
    const player = createPlayer(world);
    expect(player.y).toBe(world.groundY);
    expect(player.grounded).toBe(true);
    expect(player.facing).toBe('right');
    expect(playerRole(player)).toBe('idle');
    const settled = run(player, {}, 1);
    expect(settled).toMatchObject({ x: player.x, y: world.groundY, vx: 0, vy: 0, grounded: true });
  });

  it('runs at constant speed while a direction is held and stops the moment it is released', () => {
    const start = createPlayer(world);
    const right = run(start, { right: true }, 1.5);
    expect(right.x - start.x).toBeCloseTo(ARENA_PHYSICS.runSpeed * 1.5, 3);
    expect(right).toMatchObject({ facing: 'right', vx: ARENA_PHYSICS.runSpeed, grounded: true, y: world.groundY });
    expect(playerRole(right)).toBe('run');

    const released = run(right, {}, DT);
    expect(released.vx).toBe(0);
    expect(playerRole(released)).toBe('idle');
    const later = run(released, {}, 0.5);
    expect(later.x).toBe(released.x);
    expect(later.facing).toBe('right');

    const left = run(later, { left: true }, 1.5);
    expect(left.x - later.x).toBeCloseTo(-ARENA_PHYSICS.runSpeed * 1.5, 3);
    expect(left.facing).toBe('left');
    expect(run(left, {}, 0.5).facing).toBe('left');
  });

  it('cancels out when both directions are held', () => {
    const start = createPlayer(world);
    const both = run(start, { left: true, right: true }, 0.5);
    expect(both.x).toBe(start.x);
    expect(playerRole(both)).toBe('idle');
  });

  it('keeps the body inside the world walls', () => {
    const start = createPlayer(world);
    const far = run(start, { right: true }, 20);
    expect(far.x).toBe(world.width - ARENA_PHYSICS.halfWidth);
    expect(far.vx).toBe(0);
    const back = run(far, { left: true }, 20);
    expect(back.x).toBe(ARENA_PHYSICS.halfWidth);
  });

  it('turns one jump press into a single rise, peak, fall and exact landing on the ground', () => {
    let player = stepPlayer(createPlayer(world), { ...emptyInput(), jump: true }, world, DT);
    expect(player.grounded).toBe(false);
    expect(player.vy).toBeLessThan(0);
    expect(playerRole(player)).toBe('jump');

    let minY = player.y;
    let time = DT;
    let sawFall = false;
    while (!player.grounded && time < 3) {
      player = stepPlayer(player, emptyInput(), world, DT);
      time += DT;
      minY = Math.min(minY, player.y);
      if (!player.grounded && player.vy > 0) {
        sawFall = true;
        expect(playerRole(player)).toBe('fall');
      }
      expect(player.y).toBeLessThanOrEqual(world.groundY);
    }
    const expectedPeak = ARENA_PHYSICS.jumpSpeed ** 2 / (2 * ARENA_PHYSICS.gravity);
    expect(world.groundY - minY).toBeGreaterThan(expectedPeak * 0.95);
    expect(world.groundY - minY).toBeLessThan(expectedPeak * 1.05);
    expect(sawFall).toBe(true);
    expect(time).toBeLessThan(1.2);
    expect(player).toMatchObject({ y: world.groundY, vy: 0, grounded: true });
    expect(playerRole(player)).toBe('idle');

    const after = run(player, {}, 0.5);
    expect(after.y).toBe(world.groundY);
    expect(after.grounded).toBe(true);
  });

  it('ignores a jump request while airborne, so holding the key does not fly', () => {
    let player = stepPlayer(createPlayer(world), { ...emptyInput(), jump: true }, world, DT);
    const vy = player.vy;
    player = stepPlayer(player, { ...emptyInput(), jump: true }, world, DT);
    expect(player.vy).toBeGreaterThan(vy);
  });

  it('lands on a one-way platform top from above and falls after walking off its edge', () => {
    const platformWorld = {
      ...world,
      platforms: [{ id: 'ledge', x: 400, y: world.groundY - 80, w: 200, h: 16 }],
    };
    let player: PhysicsPlayer = { ...createPlayer(platformWorld), x: 500, y: platformWorld.groundY - 200, grounded: false };
    for (let i = 0; i < 240 && !player.grounded; i += 1) player = stepPlayer(player, emptyInput(), platformWorld, DT);
    expect(player).toMatchObject({ y: platformWorld.groundY - 80, grounded: true, vy: 0 });

    for (let i = 0; i < 240; i += 1) player = stepPlayer(player, { ...emptyInput(), right: true }, platformWorld, DT);
    expect(player.x).toBeGreaterThan(600);
    expect(player).toMatchObject({ y: platformWorld.groundY, grounded: true });

    let below: PhysicsPlayer = { ...createPlayer(platformWorld), x: 500 };
    below = stepPlayer(below, { ...emptyInput(), jump: true }, platformWorld, DT);
    let passedThrough = false;
    for (let i = 0; i < 240; i += 1) {
      below = stepPlayer(below, emptyInput(), platformWorld, DT);
      if (below.y < platformWorld.groundY - 80) passedThrough = true;
      if (below.grounded) break;
    }
    expect(passedThrough).toBe(true);
    expect(below.y).toBe(platformWorld.groundY - 80);
  });
});
