import type { RgbaImage } from '../../shared/image/rgba';
import { roleClipFor, SOURCE_FACING, type ArenaCharacter, type ArenaClip } from './character';
import { actionForKey, ARENA_CONTROLS, keyIdentity, type KeyLike } from './keys';
import {
  ARENA_PHYSICS,
  createPlayer,
  landingSurface,
  playerRole,
  stepPlayer,
  type PhysicsPlayer,
  type PlayerRole,
} from './physics';
import { drawArena, type FrameSource } from './render';
import {
  ARENA_VIEW,
  CAMERA_FOLLOW,
  centerCamera,
  createDefaultWorld,
  followCamera,
  sectionAt,
  type ArenaCamera,
  type ArenaWorld,
} from './world';

/** On-screen height of the aligned cell, in world pixels. */
export const DISPLAY_CELL_HEIGHT = 180;
/** Longest real-time slice one animation frame may simulate (a backgrounded tab must not teleport the player). */
const MAX_FRAME_DT = 0.1;
const TRACE_LENGTH = 360;
const HUD_INTERVAL_MS = 100;

export type ArenaMode = 'play' | 'preview';

export type FramePainter = (image: RgbaImage, width: number, height: number) => FrameSource | null;

export interface ArenaHud {
  mode: ArenaMode;
  selectedClipId: string | null;
  activeClipId: string | null;
  activeClipName: string | null;
  state: PlayerRole;
  facing: PhysicsPlayer['facing'];
  grounded: boolean;
  frameIndex: number;
  x: number;
  footY: number;
  section: string | null;
  cameraX: number;
}

export interface ArenaTraceSample {
  /** `performance.now()` of the animation frame, in ms. */
  t: number;
  x: number;
  footY: number;
  vx: number;
  vy: number;
  grounded: boolean;
  state: PlayerRole;
  clip: string | null;
  frameIndex: number;
  cameraX: number;
  screenX: number;
}

export interface ArenaEngineOptions {
  world?: ArenaWorld;
  painter?: FramePainter;
  dpr?: number;
}

/** Paints an RGBA frame once at its on-screen size so the render loop only blits. */
export function canvasFramePainter(image: RgbaImage, width: number, height: number): FrameSource | null {
  const full = document.createElement('canvas');
  full.width = image.width;
  full.height = image.height;
  const fullContext = full.getContext('2d');
  if (!fullContext) return null;
  fullContext.putImageData(new ImageData(image.data as Uint8ClampedArray<ArrayBuffer>, image.width, image.height), 0, 0);
  const scaled = document.createElement('canvas');
  scaled.width = Math.max(1, width);
  scaled.height = Math.max(1, height);
  const scaledContext = scaled.getContext('2d');
  if (!scaledContext) return null;
  scaledContext.imageSmoothingEnabled = true;
  scaledContext.imageSmoothingQuality = 'high';
  scaledContext.drawImage(full, 0, 0, scaled.width, scaled.height);
  return scaled;
}

/**
 * The playtest simulation: keyboard state, fixed-step physics, role-driven clip playback and the 2D
 * canvas render. React only feeds it a character and reads `hud()` / `snapshot()`.
 */
export class ArenaEngine {
  readonly world: ArenaWorld;
  private readonly painter: FramePainter | null;
  private readonly dpr: number;
  private canvas: HTMLCanvasElement | null = null;
  private context: CanvasRenderingContext2D | null = null;
  private character: ArenaCharacter | null = null;
  private frameSources = new Map<string, Array<FrameSource | null>>();
  private player: PhysicsPlayer;
  private camera: ArenaCamera;
  private readonly held = { left: new Set<string>(), right: new Set<string>(), jump: new Set<string>() };
  private jumpQueued = false;
  private accumulator = 0;
  private simTime = 0;
  private mode: ArenaMode = 'play';
  private selectedClipId: string | null = null;
  private activeClipId: string | null = null;
  private animTime = 0;
  private frameIndex = 0;
  private lastNow: number | null = null;
  private raf = 0;
  private renders = 0;
  private trace: ArenaTraceSample[] = [];
  private readonly listeners = new Set<() => void>();
  private hudValue: ArenaHud;
  private hudEmittedAt = -Infinity;

  constructor(options: ArenaEngineOptions = {}) {
    this.world = options.world ?? createDefaultWorld();
    this.painter = options.painter ?? null;
    this.dpr = options.dpr ?? 1;
    this.player = createPlayer(this.world);
    this.camera = centerCamera(this.player.x, this.world);
    this.hudValue = this.computeHud();
  }

  attachCanvas(canvas: HTMLCanvasElement | null): void {
    if (this.canvas === canvas) return;
    this.canvas = canvas;
    this.context = null;
    if (!canvas) return;
    canvas.width = Math.round(ARENA_VIEW.width * this.dpr);
    canvas.height = Math.round(ARENA_VIEW.height * this.dpr);
    this.context = canvas.getContext('2d');
    this.paintFrames();
    this.render();
  }

  setCharacter(character: ArenaCharacter | null): void {
    this.character = character;
    this.player = createPlayer(this.world);
    this.camera = centerCamera(this.player.x, this.world);
    this.releaseAll();
    this.mode = 'play';
    this.selectedClipId = character?.roles.idle ?? character?.clips[0]?.id ?? null;
    this.activeClipId = null;
    this.animTime = 0;
    this.frameIndex = 0;
    this.accumulator = 0;
    this.trace = [];
    this.paintFrames();
    this.updateAnimation(0);
    this.render();
    this.emit(true);
  }

  /** Plays one clip in place until a control key is pressed. */
  previewClip(clipId: string): void {
    if (!this.character?.clips.some((clip) => clip.id === clipId)) return;
    this.mode = 'preview';
    this.selectedClipId = clipId;
    this.activeClipId = null;
    this.updateAnimation(0);
    this.render();
    this.emit(true);
  }

  /** Puts the player on the ground at a level section's start and re-centres the camera there. */
  goToSection(sectionId: string): boolean {
    const section = this.world.sections.find((candidate) => candidate.id === sectionId);
    if (!section) return false;
    this.releaseAll();
    this.player = { x: section.spawnX, y: this.world.groundY, vx: 0, vy: 0, grounded: true, facing: 'right' };
    this.camera = centerCamera(this.player.x, this.world);
    this.accumulator = 0;
    this.mode = 'play';
    this.updateAnimation(0);
    this.render();
    this.emit(true);
    return true;
  }

  /** Returns true when the key is an arena control (the caller then prevents the browser default). */
  keyDown(event: KeyLike & { repeat?: boolean }): boolean {
    const action = actionForKey(event);
    if (!action) return false;
    const id = keyIdentity(event);
    if (action === 'jump' && !event.repeat && !this.held.jump.has(id)) this.jumpQueued = true;
    this.held[action].add(id);
    if (this.mode !== 'play') {
      this.mode = 'play';
      this.emit(true);
    }
    return true;
  }

  keyUp(event: KeyLike): boolean {
    const action = actionForKey(event);
    if (!action) return false;
    this.held[action].delete(keyIdentity(event));
    return true;
  }

  /** Forgets every held key, for example when the window loses focus and keyups would be lost. */
  releaseAll(): void {
    this.held.left.clear();
    this.held.right.clear();
    this.held.jump.clear();
    this.jumpQueued = false;
  }

  start(): void {
    if (this.raf !== 0 || typeof requestAnimationFrame !== 'function') return;
    const loop = (now: number) => {
      this.raf = requestAnimationFrame(loop);
      this.frame(now);
    };
    this.raf = requestAnimationFrame(loop);
  }

  stop(): void {
    if (this.raf !== 0) cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.lastNow = null;
    this.releaseAll();
  }

  /** One animation frame at `now` (ms): simulate the elapsed time, render and record a trace sample. */
  frame(now: number): void {
    const dt = this.lastNow === null ? 0 : Math.min(MAX_FRAME_DT, Math.max(0, (now - this.lastNow) / 1000));
    this.lastNow = now;
    this.advance(dt);
    this.render();
    this.renders += 1;
    this.trace.push({
      t: Math.round(now * 10) / 10,
      x: this.player.x,
      footY: this.player.y,
      vx: this.player.vx,
      vy: this.player.vy,
      grounded: this.player.grounded,
      state: playerRole(this.player),
      clip: this.activeClip()?.name ?? null,
      frameIndex: this.frameIndex,
      cameraX: this.camera.x,
      screenX: this.player.x - this.camera.x,
    });
    if (this.trace.length > TRACE_LENGTH) this.trace.splice(0, this.trace.length - TRACE_LENGTH);
    this.emit(false, now);
  }

  /** Advances the simulation by real seconds using whole fixed physics steps. */
  advance(dt: number): void {
    this.accumulator += dt;
    const step = ARENA_PHYSICS.step;
    while (this.accumulator >= step - 1e-9) {
      const input = { left: this.held.left.size > 0, right: this.held.right.size > 0, jump: this.jumpQueued };
      this.jumpQueued = false;
      this.player = stepPlayer(this.player, input, this.world, step);
      this.camera = followCamera(this.camera, this.player.x, this.world);
      this.accumulator -= step;
      this.simTime += step;
    }
    this.updateAnimation(dt);
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  hud = (): ArenaHud => this.hudValue;

  snapshot() {
    const character = this.character;
    const active = this.activeClip();
    const role = playerRole(this.player);
    const scale = this.displayScale();
    const roleNames = (clipId: string) =>
      character
        ? (Object.keys(character.roles) as Array<keyof ArenaCharacter['roles']>).filter((name) => character.roles[name] === clipId)
        : [];
    const clipRef = (clipId: string | null) => {
      const clip = clipId ? character?.clips.find((candidate) => candidate.id === clipId) : undefined;
      return clip ? { id: clip.id, name: clip.name, listed: clip.listed, frameCount: clip.frames.length } : null;
    };
    const listed = character?.clips.filter((clip) => clip.listed) ?? [];
    const selectedIndex = listed.findIndex((clip) => clip.id === this.selectedClipId);
    return {
      mode: this.mode,
      clips: listed.map((clip, index) => ({
        index,
        id: clip.id,
        name: clip.name,
        frameCount: clip.frames.length,
        fps: clip.fps,
        loop: clip.loop,
        roles: roleNames(clip.id),
        frameHashes: [...clip.frameHashes],
      })),
      roles: {
        run: clipRef(character?.roles.run ?? null),
        idle: clipRef(character?.roles.idle ?? null),
        jump: clipRef(character?.roles.jump ?? null),
      },
      selected:
        selectedIndex >= 0
          ? { index: selectedIndex, clipId: listed[selectedIndex]!.id, clipName: listed[selectedIndex]!.name }
          : null,
      player: {
        x: this.player.x,
        y: this.player.y,
        footY: this.player.y,
        /** Height of the feet above the ground line (y points down, so rising makes footY smaller). */
        elevation: this.world.groundY - this.player.y,
        vx: this.player.vx,
        vy: this.player.vy,
        grounded: this.player.grounded,
        facing: this.player.facing,
        state: role,
        clip: active?.name ?? null,
        clipId: active?.id ?? null,
        frameIndex: this.frameIndex,
        frameCount: active?.frames.length ?? 0,
        frameHash: active?.frameHashes[this.frameIndex] ?? null,
        screen: { x: this.player.x - this.camera.x, footY: this.player.y - this.camera.y },
        bounds: this.playerBounds(),
        body: { left: this.player.x - ARENA_PHYSICS.halfWidth, right: this.player.x + ARENA_PHYSICS.halfWidth },
        section: sectionAt(this.world, this.player.x)?.id ?? null,
        support: this.support(),
      },
      camera: {
        x: this.camera.x,
        y: this.camera.y,
        follow: { ...CAMERA_FOLLOW },
        maxX: Math.max(0, this.world.width - ARENA_VIEW.width),
      },
      world: {
        width: this.world.width,
        height: this.world.height,
        groundY: this.world.groundY,
        spawnX: this.world.spawnX,
        platforms: this.world.platforms.map((platform) => ({ ...platform })),
        sections: this.world.sections.map((section) => ({ ...section })),
      },
      view: {
        width: ARENA_VIEW.width,
        height: ARENA_VIEW.height,
        canvasWidth: this.canvas?.width ?? null,
        canvasHeight: this.canvas?.height ?? null,
        displayCellHeight: DISPLAY_CELL_HEIGHT,
        spriteScale: scale,
        sourceFacing: SOURCE_FACING,
      },
      input: { left: this.held.left.size > 0, right: this.held.right.size > 0, jump: this.held.jump.size > 0 },
      controls: { left: [...ARENA_CONTROLS.left], right: [...ARENA_CONTROLS.right], jump: [...ARENA_CONTROLS.jump] },
      physics: { ...ARENA_PHYSICS },
      running: this.raf !== 0,
      simTime: this.simTime,
      renders: this.renders,
      fps: this.measuredFps(),
      trace: this.trace.map((sample) => ({ ...sample })),
    };
  }

  dispose(): void {
    this.stop();
    this.listeners.clear();
    this.canvas = null;
    this.context = null;
    this.frameSources.clear();
  }

  /** Render rate over the most recent second of trace samples. */
  private measuredFps(): number {
    const last = this.trace[this.trace.length - 1];
    if (!last) return 0;
    const recent = this.trace.filter((sample) => last.t - sample.t <= 1000);
    const span = last.t - recent[0]!.t;
    return span > 0 ? Math.round(((recent.length - 1) * 1000 * 10) / span) / 10 : 0;
  }

  /** The drawn sprite rectangle in world and screen pixels, and whether it lies wholly inside the view. */
  private playerBounds() {
    const character = this.character;
    if (!character) return null;
    const scale = this.displayScale();
    const frame = this.activeClip()?.frames[this.frameIndex];
    const width = (frame?.width ?? character.geometry.cellW) * scale;
    const height = (frame?.height ?? character.geometry.cellH) * scale;
    const pivot = character.geometry.pivotX * scale;
    const left = this.player.facing === SOURCE_FACING ? this.player.x - pivot : this.player.x - (width - pivot);
    const top = this.player.y - (character.geometry.baselineY + 1) * scale;
    const world = { left, right: left + width, top, bottom: top + height };
    const screen = {
      left: world.left - this.camera.x,
      right: world.right - this.camera.x,
      top: world.top - this.camera.y,
      bottom: world.bottom - this.camera.y,
    };
    const visible = screen.left >= 0 && screen.top >= 0 && screen.right <= ARENA_VIEW.width && screen.bottom <= ARENA_VIEW.height;
    return { world, screen, visible };
  }

  /** What the feet rest on: a platform id, 'ground', or null while airborne. */
  private support(): string | null {
    if (!this.player.grounded) return null;
    const platform = this.world.platforms.find(
      (candidate) => candidate.y === this.player.y && this.player.x >= candidate.x && this.player.x <= candidate.x + candidate.w,
    );
    if (platform) return platform.id;
    return this.player.y === this.world.groundY ? 'ground' : null;
  }

  private activeClip(): ArenaClip | null {
    if (!this.activeClipId) return null;
    return this.character?.clips.find((clip) => clip.id === this.activeClipId) ?? null;
  }

  private desiredClipId(): string | null {
    const character = this.character;
    if (!character) return null;
    if (this.mode === 'preview' && this.selectedClipId) return this.selectedClipId;
    const role = roleClipFor(playerRole(this.player));
    return character.roles[role] ?? character.roles.idle ?? character.clips[0]?.id ?? null;
  }

  private updateAnimation(dt: number): void {
    const desired = this.desiredClipId();
    if (desired !== this.activeClipId) {
      this.activeClipId = desired;
      this.animTime = 0;
    } else {
      this.animTime += dt;
    }
    const clip = this.activeClip();
    const count = clip?.frames.length ?? 0;
    if (!clip || count === 0) {
      this.frameIndex = 0;
      return;
    }
    const step = Math.floor(this.animTime * Math.max(1, clip.fps) + 1e-6);
    this.frameIndex = clip.loop ? step % count : Math.min(count - 1, step);
  }

  private displayScale(): number {
    return this.character ? DISPLAY_CELL_HEIGHT / this.character.geometry.cellH : 0;
  }

  private paintFrames(): void {
    this.frameSources.clear();
    const character = this.character;
    if (!character || !this.painter || !this.context) return;
    const scale = this.displayScale() * this.dpr;
    for (const clip of character.clips) {
      this.frameSources.set(
        clip.id,
        clip.frames.map((frame) =>
          this.painter!(frame, Math.round(frame.width * scale), Math.round(frame.height * scale)),
        ),
      );
    }
  }

  private render(): void {
    const context = this.context;
    if (!context) return;
    const character = this.character;
    const active = this.activeClip();
    const source = active ? (this.frameSources.get(active.id)?.[this.frameIndex] ?? null) : null;
    const scale = this.displayScale();
    const shadowY = landingSurface(this.world, this.player.x, this.player.y, Number.POSITIVE_INFINITY);
    drawArena(context, {
      dpr: this.dpr,
      world: this.world,
      camera: this.camera,
      player: this.player,
      shadowY: shadowY ?? this.world.groundY,
      sprite:
        character && source && active
          ? {
              source,
              width: (active.frames[this.frameIndex]?.width ?? character.geometry.cellW) * scale,
              height: (active.frames[this.frameIndex]?.height ?? character.geometry.cellH) * scale,
              pivotX: character.geometry.pivotX * scale,
              footOffset: (character.geometry.baselineY + 1) * scale,
              flip: this.player.facing !== SOURCE_FACING,
            }
          : null,
    });
  }

  private computeHud(): ArenaHud {
    const active = this.activeClip();
    return {
      mode: this.mode,
      selectedClipId: this.selectedClipId,
      activeClipId: active?.id ?? null,
      activeClipName: active?.name ?? null,
      state: playerRole(this.player),
      facing: this.player.facing,
      grounded: this.player.grounded,
      frameIndex: this.frameIndex,
      x: Math.round(this.player.x),
      footY: Math.round(this.player.y),
      section: sectionAt(this.world, this.player.x)?.id ?? null,
      cameraX: Math.round(this.camera.x),
    };
  }

  /** Publishes the HUD: immediately for discrete changes, at most every 100 ms for position-only ones. */
  private emit(force: boolean, now = 0): void {
    const next = this.computeHud();
    const previous = this.hudValue;
    const discrete =
      next.mode !== previous.mode ||
      next.selectedClipId !== previous.selectedClipId ||
      next.activeClipId !== previous.activeClipId ||
      next.state !== previous.state ||
      next.facing !== previous.facing ||
      next.grounded !== previous.grounded ||
      next.frameIndex !== previous.frameIndex ||
      next.section !== previous.section;
    const moved = next.x !== previous.x || next.footY !== previous.footY || next.cameraX !== previous.cameraX;
    if (!force && !discrete && !(moved && now - this.hudEmittedAt >= HUD_INTERVAL_MS)) return;
    this.hudValue = next;
    this.hudEmittedAt = now;
    for (const listener of this.listeners) listener();
  }
}
