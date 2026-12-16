import { describe, expect, it } from 'vitest';
import { ARENA_VIEW, CAMERA_FOLLOW, centerCamera, createDefaultWorld, followCamera, sectionAt } from '../../../../src/studio/arena/world';
import { ARENA_PHYSICS, createPlayer, emptyInput, stepPlayer, type ArenaInput, type PhysicsPlayer } from '../../../../src/studio/arena/physics';

const world = createDefaultWorld();
const DT = ARENA_PHYSICS.step;
const PEAK = ARENA_PHYSICS.jumpSpeed ** 2 / (2 * ARENA_PHYSICS.gravity);

function steps(player: PhysicsPlayer, input: Partial<ArenaInput>, count: number, onStep?: (p: PhysicsPlayer) => void) {
  let current = player;
  for (let i = 0; i < count; i += 1) {
    current = stepPlayer(current, { ...emptyInput(), ...input }, world, DT);
    onStep?.(current);
  }
  return current;
}

describe('default arena world', () => {
  it('lays out flat ground, a raised-platform section and a long camera run in order', () => {
    expect(world.sections.map((section) => section.id)).toEqual(['flat-ground', 'raised-platform', 'camera-run']);
    for (let i = 1; i < world.sections.length; i += 1) expect(world.sections[i]!.x0).toBe(world.sections[i - 1]!.x1);
    expect(world.sections[0]!.x0).toBe(0);
    expect(world.sections.at(-1)!.x1).toBe(world.width);
    const camera = world.sections.find((section) => section.id === 'camera-run')!;
    expect(camera.x1 - camera.x0).toBeGreaterThanOrEqual(ARENA_VIEW.width * 2);
    expect(sectionAt(world, world.spawnX)?.id).toBe('flat-ground');
    for (const section of world.sections) expect(sectionAt(world, section.spawnX)?.id).toBe(section.id);
  });

  it('keeps flat ground clear around the spawn so runs and jumps there stay on the ground', () => {
    const flat = world.sections[0]!;
    for (const platform of world.platforms) expect(platform.x).toBeGreaterThan(flat.x1);
  });

  it('places a raised platform that a jump can reach, and camera markers that it cannot', () => {
    const raised = world.platforms.find((platform) => platform.id === 'raised-platform')!;
    const section = world.sections.find((candidate) => candidate.id === 'raised-platform')!;
    expect(raised.x).toBeGreaterThan(section.spawnX);
    expect(raised.x + raised.w).toBeLessThan(section.x1);
    const height = world.groundY - raised.y;
    expect(height).toBeGreaterThan(60);
    expect(height).toBeLessThan(PEAK - 20);
    for (const marker of world.platforms.filter((platform) => platform.id !== 'raised-platform')) {
      expect(sectionAt(world, marker.x)?.id).toBe('camera-run');
      expect(world.groundY - marker.y).toBeGreaterThan(PEAK + 10);
    }
  });

  it('lands a running jump on the raised platform, holds it, then falls off its edge to the ground', () => {
    const raised = world.platforms.find((platform) => platform.id === 'raised-platform')!;
    const section = world.sections.find((candidate) => candidate.id === 'raised-platform')!;
    let player: PhysicsPlayer = { ...createPlayer(world), x: section.spawnX };
    player = steps(player, { right: true }, Math.round((raised.x - 60 - player.x) / ARENA_PHYSICS.runSpeed / DT));
    player = stepPlayer(player, { ...emptyInput(), right: true, jump: true }, world, DT);
    let lowest = -Infinity;
    for (let i = 0; i < 240 && !player.grounded; i += 1) {
      player = stepPlayer(player, { ...emptyInput(), right: true }, world, DT);
    }
    expect(player).toMatchObject({ grounded: true, y: raised.y, vy: 0 });
    player = steps(player, {}, 60, (p) => {
      lowest = Math.max(lowest, p.y);
      expect(p.grounded).toBe(true);
    });
    expect(lowest).toBe(raised.y);

    let airborneSteps = 0;
    let airborneMove = 0;
    let leftEdge = false;
    for (let i = 0; i < 600; i += 1) {
      const before = player;
      player = stepPlayer(player, { ...emptyInput(), right: true }, world, DT);
      if (!player.grounded) {
        leftEdge = true;
        airborneSteps += 1;
        airborneMove += player.x - before.x;
        expect(player.y).toBeLessThanOrEqual(world.groundY);
      }
      if (leftEdge && player.grounded) break;
    }
    expect(leftEdge).toBe(true);
    expect(airborneSteps).toBeGreaterThan(5);
    expect(airborneMove).toBeGreaterThan(0);
    expect(player).toMatchObject({ grounded: true, y: world.groundY, vy: 0 });
    expect(player.x).toBeGreaterThan(raised.x + raised.w);
  });
});

describe('arena camera', () => {
  it('starts centred on the spawn clamped to the world', () => {
    expect(centerCamera(world.spawnX, world)).toEqual({ x: 0, y: 0 });
    expect(centerCamera(world.width, world).x).toBe(world.width - ARENA_VIEW.width);
    expect(centerCamera(2000, world).x).toBe(2000 - ARENA_VIEW.width / 2);
  });

  it('holds still inside the follow band and follows travel beyond either edge', () => {
    const start = { x: 0, y: 0 };
    expect(followCamera(start, CAMERA_FOLLOW.right, world)).toEqual(start);
    expect(followCamera(start, CAMERA_FOLLOW.right + 50, world)).toEqual({ x: 50, y: 0 });
    const moved = { x: 1000, y: 0 };
    expect(followCamera(moved, 1000 + CAMERA_FOLLOW.left - 30, world)).toEqual({ x: 970, y: 0 });
    expect(followCamera(moved, 1000 + 480, world)).toEqual(moved);
    expect(followCamera({ x: 10, y: 0 }, 5, world)).toEqual({ x: 0, y: 0 });
    expect(followCamera({ x: 3800, y: 0 }, world.width, world).x).toBe(world.width - ARENA_VIEW.width);
  });
});
