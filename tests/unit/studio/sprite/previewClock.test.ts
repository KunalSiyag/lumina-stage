import { describe, expect, it } from 'vitest';
import {
  MAX_CLOCK_DT_MS,
  clampFps,
  clampFrameIndex,
  createPreviewClock,
  stepPreviewClock,
} from '../../../../src/studio/sprite/previewClock';

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

describe('previewClock', () => {
  it('anchors on the first tick without prematurely advancing', () => {
    const start = createPreviewClock();
    const res = stepPreviewClock(start, 1000, {
      frameIndex: 0,
      frameCount: 4,
      fps: 4,
      loop: true,
      playing: true,
    });
    expect(res.frameIndex).toBe(0);
    expect(res.playing).toBe(true);
    expect(res.advanced).toBe(0);
    expect(res.clock.lastTickMs).toBe(1000);
    expect(res.clock.accumulatorMs).toBe(0);
  });

  it('advances 0,1,2,3,0 at 4 fps with 250 ms median dwell under 60 Hz ticks', () => {
    let clock = createPreviewClock();
    let frameIndex = 0;
    const transitions: Array<{ frame: number; at: number }> = [{ frame: 0, at: 0 }];
    const dt = 1000 / 60;

    for (let i = 0; i <= 150; i++) {
      const now = i * dt;
      const res = stepPreviewClock(clock, now, {
        frameIndex,
        frameCount: 4,
        fps: 4,
        loop: true,
        playing: true,
      });
      clock = res.clock;
      if (res.frameIndex !== frameIndex) {
        frameIndex = res.frameIndex;
        transitions.push({ frame: frameIndex, at: now });
      }
    }

    expect(transitions.map((t) => t.frame)).toEqual([0, 1, 2, 3, 0, 1, 2, 3, 0, 1, 2]);
    const dwells = transitions.slice(1).map((t, idx) => t.at - transitions[idx]!.at);
    expect(median(dwells)).toBeCloseTo(250, 1);
  });

  it('advances 0,1,2,3,0 at 12 fps with 83.33 ms median dwell under 60 Hz ticks', () => {
    let clock = createPreviewClock();
    let frameIndex = 0;
    const transitions: Array<{ frame: number; at: number }> = [{ frame: 0, at: 0 }];
    const dt = 1000 / 60;

    for (let i = 0; i <= 60; i++) {
      const now = i * dt;
      const res = stepPreviewClock(clock, now, {
        frameIndex,
        frameCount: 4,
        fps: 12,
        loop: true,
        playing: true,
      });
      clock = res.clock;
      if (res.frameIndex !== frameIndex) {
        frameIndex = res.frameIndex;
        transitions.push({ frame: frameIndex, at: now });
      }
    }

    expect(transitions.map((t) => t.frame)).toEqual([0, 1, 2, 3, 0, 1, 2, 3, 0, 1, 2, 3, 0]);
    const dwells = transitions.slice(1).map((t, idx) => t.at - transitions[idx]!.at);
    expect(median(dwells)).toBeCloseTo(1000 / 12, 1);
  });

  it('preserves fractional remainder so 24 fps advances 24 frames in 1000 ms', () => {
    let clock = createPreviewClock();
    let frameIndex = 0;
    let totalAdvanced = 0;
    const dt = 1000 / 60;

    for (let i = 0; i <= 60; i++) {
      const res = stepPreviewClock(clock, i * dt, {
        frameIndex,
        frameCount: 8,
        fps: 24,
        loop: true,
        playing: true,
      });
      clock = res.clock;
      frameIndex = res.frameIndex;
      totalAdvanced += res.advanced;
    }

    expect(totalAdvanced).toBe(24);
    expect(frameIndex).toBe(0);
  });

  it('holds the last frame and stops playing when loop is false', () => {
    let clock = createPreviewClock();
    let frameIndex = 0;
    let playing = true;
    const seen: number[] = [0];

    for (let t = 0; t <= 1250; t += 50) {
      if (!playing) break;
      const res = stepPreviewClock(clock, t, {
        frameIndex,
        frameCount: 4,
        fps: 4,
        loop: false,
        playing,
      });
      clock = res.clock;
      if (res.frameIndex !== frameIndex) seen.push(res.frameIndex);
      frameIndex = res.frameIndex;
      playing = res.playing;
    }

    expect(seen).toEqual([0, 1, 2, 3]);
    expect(frameIndex).toBe(3);
    expect(playing).toBe(false);
  });

  it('handles 1-frame clips cleanly in both loop and once modes', () => {
    let clock = createPreviewClock();
    let res = stepPreviewClock(clock, 0, { frameIndex: 0, frameCount: 1, fps: 12, loop: true, playing: true });
    res = stepPreviewClock(res.clock, 250, { frameIndex: res.frameIndex, frameCount: 1, fps: 12, loop: true, playing: true });
    expect(res.frameIndex).toBe(0);
    expect(res.playing).toBe(true);

    clock = createPreviewClock();
    res = stepPreviewClock(clock, 0, { frameIndex: 0, frameCount: 1, fps: 4, loop: false, playing: true });
    res = stepPreviewClock(res.clock, 250, { frameIndex: res.frameIndex, frameCount: 1, fps: 4, loop: false, playing: true });
    expect(res.frameIndex).toBe(0);
    expect(res.playing).toBe(false);
  });

  it('resets accumulated remainder on fps change without skipping frames', () => {
    const clock = createPreviewClock();
    const frameIndex = 0;
    // Play at 4 fps until 200 ms have accumulated on frame 0
    let res = stepPreviewClock(clock, 0, { frameIndex, frameCount: 4, fps: 4, loop: true, playing: true });
    res = stepPreviewClock(res.clock, 200, { frameIndex: res.frameIndex, frameCount: 4, fps: 4, loop: true, playing: true });
    expect(res.frameIndex).toBe(0);
    expect(res.clock.accumulatorMs).toBe(200);

    // Switch to 12 fps (83.33 ms/frame): must NOT immediately jump 2 frames
    res = stepPreviewClock(res.clock, 216, { frameIndex: res.frameIndex, frameCount: 4, fps: 12, loop: true, playing: true });
    expect(res.frameIndex).toBe(0);
    expect(res.advanced).toBe(0);
    expect(res.clock.accumulatorMs).toBe(0);

    // Next 84 ms advances cleanly to frame 1
    res = stepPreviewClock(res.clock, 300, { frameIndex: res.frameIndex, frameCount: 4, fps: 12, loop: true, playing: true });
    expect(res.frameIndex).toBe(1);
    expect(res.advanced).toBe(1);
  });

  it('ignores non-monotonic timestamps and clamps huge background-tab deltas', () => {
    let clock = createPreviewClock();
    let res = stepPreviewClock(clock, 500, { frameIndex: 0, frameCount: 4, fps: 4, loop: true, playing: true });
    clock = res.clock;
    // Non-monotonic timestamp
    res = stepPreviewClock(clock, 450, { frameIndex: 0, frameCount: 4, fps: 4, loop: true, playing: true });
    expect(res.frameIndex).toBe(0);
    expect(res.clock.lastTickMs).toBe(500);

    // Background tab pause of 30 seconds is clamped to MAX_CLOCK_DT_MS (1000 ms = 4 frames at 4 fps)
    res = stepPreviewClock(res.clock, 30_500, { frameIndex: 0, frameCount: 10, fps: 4, loop: true, playing: true });
    expect(res.advanced).toBe(Math.floor(MAX_CLOCK_DT_MS / 250));
    expect(res.frameIndex).toBe(4);
  });

  it('clamps frame indices and fps bounds safely', () => {
    expect(clampFrameIndex(-3, 4)).toBe(0);
    expect(clampFrameIndex(9, 4)).toBe(3);
    expect(clampFrameIndex(2, 0)).toBe(0);
    expect(clampFps(0)).toBe(1);
    expect(clampFps(120)).toBe(60);
    expect(clampFps(12)).toBe(12);
  });
});
