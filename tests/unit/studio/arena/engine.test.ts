import { describe, expect, it } from 'vitest';
import { createImage, type RgbaImage } from '../../../../src/shared/image/rgba';
import { ArenaEngine } from '../../../../src/studio/arena/ArenaEngine';
import { buildArenaCharacter } from '../../../../src/studio/arena/character';
import { ARENA_PHYSICS } from '../../../../src/studio/arena/physics';
import type { ChosenSpriteClip, ChosenSpriteProject } from '../../../../src/studio/library/types';

function frame(value: number): RgbaImage {
  const image = createImage(8, 16);
  image.data.fill(value);
  return image;
}

function clip(id: string, name: string, frames: number, fps: number): ChosenSpriteClip {
  return {
    id,
    name,
    stripAssetId: null,
    requestedCount: frames,
    boxes: [],
    manualBoxes: null,
    frameAssetIds: Array.from({ length: frames }, (_, index) => `${id}-f${index}`),
    frames: Array.from({ length: frames }, (_, index) => frame(index + 1)),
    frameHashes: Array.from({ length: frames }, (_, index) => `${id}-h${index}`),
    fps,
    loop: true,
  };
}

function project(clips: ChosenSpriteClip[]): ChosenSpriteProject {
  return {
    source: 'sample',
    id: 'p1',
    name: 'Fox',
    anchor: null,
    strips: [],
    clips,
    alignment: {
      cell: { w: 8, h: 16 },
      pivot: { x: 0.5, y: 1 },
      horizontal: 'box-center',
      scaleReference: 'median',
      padding: 0,
      baselineOffset: 0,
    },
    preview: { fps: 8, loop: true, activeClipId: null },
    missingAssetIds: [],
  };
}

const FOX = project([clip('c-idle', 'idle', 4, 8), clip('c-walk', 'walk', 4, 12), clip('c-jump', 'jump', 1, 12)]);

/** Drives the engine with rAF-like timestamps at 60 Hz. */
function play(engine: ArenaEngine, start: number, ms: number): number {
  let now = start;
  for (const end = start + ms; now < end; now += 1000 / 60) engine.frame(now);
  engine.frame(now);
  return now;
}

describe('arena role mapping', () => {
  it('maps run to walk, idle to idle and jump to jump for the sample shape', () => {
    const character = buildArenaCharacter(FOX);
    expect(character.roles).toEqual({ run: 'c-walk', idle: 'c-idle', jump: 'c-jump' });
    expect(character.clips.every((entry) => entry.listed)).toBe(true);
    expect(character.geometry).toEqual({ cellW: 8, cellH: 16, pivotX: 4, baselineY: 15 });
  });

  it('derives an unlisted one-frame jump from the run clip when the project has none', () => {
    const character = buildArenaCharacter(project([clip('c-run', 'run', 6, 12), clip('c-idle', 'idle', 2, 6)]));
    expect(character.roles.run).toBe('c-run');
    const jump = character.clips.find((entry) => entry.id === character.roles.jump)!;
    expect(jump).toMatchObject({ listed: false, name: 'jump' });
    expect(jump.frames).toHaveLength(1);
    expect(character.clips.filter((entry) => entry.listed).map((entry) => entry.name)).toEqual(['run', 'idle']);
  });
});

describe('ArenaEngine', () => {
  it('starts idle on the ground with the idle clip selected and animating', () => {
    const engine = new ArenaEngine();
    engine.setCharacter(buildArenaCharacter(FOX));
    let snap = engine.snapshot();
    expect(snap.mode).toBe('play');
    expect(snap.selected).toEqual({ index: 0, clipId: 'c-idle', clipName: 'idle' });
    expect(snap.player).toMatchObject({ state: 'idle', clip: 'idle', grounded: true, footY: snap.world.groundY, elevation: 0 });
    play(engine, 0, 300);
    snap = engine.snapshot();
    expect(snap.player.clip).toBe('idle');
    expect(snap.player.frameIndex).toBe(2);
    expect(snap.trace.length).toBeGreaterThan(10);
  });

  it('previews any listed clip in place, and a control key returns to play', () => {
    const engine = new ArenaEngine();
    engine.setCharacter(buildArenaCharacter(FOX));
    engine.previewClip('c-walk');
    let now = play(engine, 0, 100);
    let snap = engine.snapshot();
    expect(snap).toMatchObject({ mode: 'preview', selected: { clipName: 'walk', index: 1 } });
    expect(snap.player).toMatchObject({ clip: 'walk', frameIndex: 1, state: 'idle' });
    const x = snap.player.x;

    engine.previewClip('c-jump');
    now = play(engine, now, 500);
    snap = engine.snapshot();
    expect(snap.player).toMatchObject({ clip: 'jump', frameIndex: 0, x });

    expect(engine.keyDown({ key: 'ArrowRight', code: 'ArrowRight' })).toBe(true);
    play(engine, now, 50);
    snap = engine.snapshot();
    expect(snap.mode).toBe('play');
    expect(snap.player).toMatchObject({ state: 'run', clip: 'walk' });
  });

  it('runs while a key is held without repeats and settles on idle after release', () => {
    const engine = new ArenaEngine();
    engine.setCharacter(buildArenaCharacter(FOX));
    const startX = engine.snapshot().player.x;
    engine.keyDown({ key: 'ArrowRight', code: 'ArrowRight' });
    let now = play(engine, 0, 1500);
    let snap = engine.snapshot();
    expect(snap.player).toMatchObject({ state: 'run', clip: 'walk', facing: 'right', grounded: true });
    expect(snap.player.x - startX).toBeGreaterThan(ARENA_PHYSICS.runSpeed * 1.45);
    expect(snap.input.right).toBe(true);

    engine.keyUp({ key: 'ArrowRight', code: 'ArrowRight' });
    now = play(engine, now, 100);
    const settledX = engine.snapshot().player.x;
    now = play(engine, now, 500);
    snap = engine.snapshot();
    expect(snap.player).toMatchObject({ state: 'idle', clip: 'idle', x: settledX, facing: 'right' });

    engine.keyDown({ key: 'a', code: 'KeyA' });
    now = play(engine, now, 1500);
    snap = engine.snapshot();
    expect(snap.player).toMatchObject({ state: 'run', clip: 'walk', facing: 'left' });
    expect(snap.player.x).toBeLessThan(settledX - ARENA_PHYSICS.runSpeed * 1.45);
    engine.keyUp({ key: 'a', code: 'KeyA' });
    play(engine, now, 300);
    expect(engine.snapshot().player).toMatchObject({ state: 'idle', clip: 'idle', facing: 'left' });
  });

  it('jumps once per press even when the press is shorter than a frame, and lands back to idle', () => {
    const engine = new ArenaEngine();
    engine.setCharacter(buildArenaCharacter(FOX));
    const groundY = engine.snapshot().world.groundY;
    engine.frame(0);
    engine.keyDown({ key: ' ', code: 'Space' });
    engine.keyUp({ key: ' ', code: 'Space' });
    const now = play(engine, 16, 120);
    let snap = engine.snapshot();
    expect(snap.player).toMatchObject({ state: 'jump', clip: 'jump', grounded: false });
    expect(snap.player.footY).toBeLessThan(groundY);

    play(engine, now, 1500);
    snap = engine.snapshot();
    expect(snap.player).toMatchObject({ state: 'idle', clip: 'idle', grounded: true, footY: groundY, vy: 0 });
    const airborne = snap.trace.filter((sample) => !sample.grounded);
    expect(airborne.some((sample) => sample.vy < 0)).toBe(true);
    expect(airborne.some((sample) => sample.vy > 0)).toBe(true);
    expect(Math.min(...snap.trace.map((sample) => sample.footY))).toBeLessThan(groundY - 100);
  });

  it('ignores auto-repeat and keeps a held jump key from bouncing', () => {
    const engine = new ArenaEngine();
    engine.setCharacter(buildArenaCharacter(FOX));
    engine.frame(0);
    engine.keyDown({ key: ' ', code: 'Space' });
    const now = play(engine, 16, 1500);
    engine.keyDown({ key: ' ', code: 'Space', repeat: true });
    play(engine, now, 300);
    expect(engine.snapshot().player).toMatchObject({ grounded: true, state: 'idle' });
    engine.keyUp({ key: ' ', code: 'Space' });
    expect(engine.keyDown({ key: 'x', code: 'KeyX' })).toBe(false);
  });

  it('forgets held keys when focus is lost', () => {
    const engine = new ArenaEngine();
    engine.setCharacter(buildArenaCharacter(FOX));
    engine.keyDown({ key: 'ArrowLeft', code: 'ArrowLeft' });
    engine.releaseAll();
    play(engine, 0, 200);
    expect(engine.snapshot().player).toMatchObject({ vx: 0, state: 'idle' });
  });
});

describe('ArenaEngine world and camera', () => {
  it('keeps the camera still until the follow threshold, then follows the player both ways', () => {
    const engine = new ArenaEngine();
    engine.setCharacter(buildArenaCharacter(FOX));
    let snap = engine.snapshot();
    expect(snap.camera).toMatchObject({ x: 0, y: 0 });
    engine.keyDown({ key: 'ArrowRight', code: 'ArrowRight' });
    let now = play(engine, 0, 300);
    expect(engine.snapshot().camera.x).toBe(0);
    now = play(engine, now, 2700);
    snap = engine.snapshot();
    expect(snap.camera.x).toBeGreaterThan(400);
    expect(snap.player.screen.x).toBeCloseTo(snap.player.x - snap.camera.x, 6);
    expect(snap.player.screen.x).toBeLessThanOrEqual(snap.camera.follow.right + 1e-6);
    expect(snap.player.bounds?.visible).toBe(true);
    engine.keyUp({ key: 'ArrowRight', code: 'ArrowRight' });
    now = play(engine, now, 200);
    const stopped = engine.snapshot();
    now = play(engine, now, 500);
    expect(engine.snapshot().player.x).toBe(stopped.player.x);
    expect(engine.snapshot().camera.x).toBe(stopped.camera.x);

    engine.keyDown({ key: 'ArrowLeft', code: 'ArrowLeft' });
    play(engine, now, 1500);
    engine.keyUp({ key: 'ArrowLeft', code: 'ArrowLeft' });
    snap = engine.snapshot();
    expect(snap.camera.x).toBeLessThan(stopped.camera.x);
    expect(snap.player.screen.x).toBeGreaterThanOrEqual(snap.camera.follow.left - 1e-6);
    expect(snap.trace.at(-1)).toMatchObject({ cameraX: snap.camera.x });
  });

  it('moves to a level section start, re-centres the camera and reports the support underfoot', () => {
    const engine = new ArenaEngine();
    engine.setCharacter(buildArenaCharacter(FOX));
    expect(engine.snapshot().player).toMatchObject({ section: 'flat-ground', support: 'ground' });
    engine.goToSection('raised-platform');
    const snap = engine.snapshot();
    const section = snap.world.sections.find((candidate) => candidate.id === 'raised-platform')!;
    expect(snap.player).toMatchObject({ x: section.spawnX, footY: snap.world.groundY, grounded: true, section: 'raised-platform' });
    expect(snap.player.screen.x).toBeCloseTo(480, 6);
    expect(engine.goToSection('nowhere')).toBe(false);

    const raised = snap.world.platforms.find((platform) => platform.id === 'raised-platform')!;
    engine.keyDown({ key: 'ArrowRight', code: 'ArrowRight' });
    let now = play(engine, 0, ((raised.x - 60 - section.spawnX) / ARENA_PHYSICS.runSpeed) * 1000);
    engine.keyDown({ key: ' ', code: 'Space' });
    engine.keyUp({ key: ' ', code: 'Space' });
    now = play(engine, now, 900);
    engine.keyUp({ key: 'ArrowRight', code: 'ArrowRight' });
    play(engine, now, 600);
    expect(engine.snapshot().player).toMatchObject({ grounded: true, footY: raised.y, support: 'raised-platform', state: 'idle' });
  });
});
