export const MIN_PREVIEW_FPS = 1;
export const MAX_PREVIEW_FPS = 60;
/** Cap a single rAF delta so returning from a backgrounded tab cannot spin through huge jumps. */
export const MAX_CLOCK_DT_MS = 1000;
/** Sub-microsecond slack to avoid IEEE-754 boundary misses such as 249.99999999999997 ms at 4 fps. */
const BOUNDARY_EPSILON_MS = 1e-6;

export interface PreviewClock {
  /** Monotonic timestamp (ms) of the previous rAF tick, or null until anchored. */
  lastTickMs: number | null;
  /** Fractional milliseconds accumulated toward the next frame boundary. */
  accumulatorMs: number;
  /** FPS active on the previous tick so mid-playback FPS changes reset accumulated remainder cleanly. */
  lastFps: number | null;
}

export interface ClockStepInput {
  frameIndex: number;
  frameCount: number;
  fps: number;
  loop: boolean;
  playing: boolean;
}

export interface ClockStepResult {
  clock: PreviewClock;
  frameIndex: number;
  playing: boolean;
  /** Count of frame boundaries crossed on this tick (0 when staying on the current frame). */
  advanced: number;
}

export function createPreviewClock(): PreviewClock {
  return { lastTickMs: null, accumulatorMs: 0, lastFps: null };
}

export function clampFrameIndex(index: number, frameCount: number): number {
  if (frameCount <= 0 || !Number.isFinite(index)) return 0;
  return Math.max(0, Math.min(frameCount - 1, Math.trunc(index)));
}

export function clampFps(fps: number): number {
  if (!Number.isFinite(fps)) return 12;
  return Math.max(MIN_PREVIEW_FPS, Math.min(MAX_PREVIEW_FPS, Math.round(fps)));
}

/**
 * Pure monotonic frame clock transition. Preserves sub-frame accumulator remainder so playback
 * matches `1000 / fps` without cumulative drift across display refresh rates.
 */
export function stepPreviewClock(clock: PreviewClock, nowMs: number, input: ClockStepInput): ClockStepResult {
  const safeIndex = clampFrameIndex(input.frameIndex, input.frameCount);
  if (!input.playing || input.frameCount <= 0) {
    return {
      clock: createPreviewClock(),
      frameIndex: safeIndex,
      playing: false,
      advanced: 0,
    };
  }

  const fps = clampFps(input.fps);
  const frameMs = 1000 / fps;

  if (clock.lastTickMs === null || (clock.lastFps !== null && clock.lastFps !== fps)) {
    return {
      clock: { lastTickMs: nowMs, accumulatorMs: 0, lastFps: fps },
      frameIndex: safeIndex,
      playing: true,
      advanced: 0,
    };
  }

  const rawDt = nowMs - clock.lastTickMs;
  if (!Number.isFinite(rawDt) || rawDt <= 0) {
    return {
      clock,
      frameIndex: safeIndex,
      playing: true,
      advanced: 0,
    };
  }

  const dt = Math.min(rawDt, MAX_CLOCK_DT_MS);
  const total = clock.accumulatorMs + dt;
  const steps = Math.floor((total + BOUNDARY_EPSILON_MS) / frameMs);

  if (steps <= 0) {
    return {
      clock: { lastTickMs: nowMs, accumulatorMs: total, lastFps: fps },
      frameIndex: safeIndex,
      playing: true,
      advanced: 0,
    };
  }

  if (input.loop) {
    const nextIndex = (safeIndex + steps) % input.frameCount;
    const remainder = Math.max(0, total - steps * frameMs);
    return {
      clock: { lastTickMs: nowMs, accumulatorMs: remainder, lastFps: fps },
      frameIndex: nextIndex,
      playing: true,
      advanced: steps,
    };
  }

  const target = safeIndex + steps;
  if (target >= input.frameCount) {
    const lastIndex = input.frameCount - 1;
    return {
      clock: createPreviewClock(),
      frameIndex: lastIndex,
      playing: false,
      advanced: Math.max(0, lastIndex - safeIndex),
    };
  }

  const remainder = Math.max(0, total - steps * frameMs);
  return {
    clock: { lastTickMs: nowMs, accumulatorMs: remainder, lastFps: fps },
    frameIndex: target,
    playing: true,
    advanced: steps,
  };
}
