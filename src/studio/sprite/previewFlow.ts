import { create } from 'zustand';
import {
  clampFrameIndex,
  createPreviewClock,
  type ClockStepResult,
  type PreviewClock,
} from './previewClock';

export type PreviewBackdrop = 'checker' | 'dark' | 'light';
export type PreviewZoom = 'fit' | '1x' | '2x';

interface PreviewFlowState {
  clipId: string | null;
  frameIndex: number;
  playing: boolean;
  clock: PreviewClock;
  /** SHA-256 RGBA hash of the frame currently painted onto `preview-canvas`, or null if none. */
  displayedFrameHash: string | null;
  background: PreviewBackdrop;
  zoom: PreviewZoom;
  showGuides: boolean;
}

interface PreviewFlowActions {
  syncClip: (clipId: string | null, frameCount: number) => void;
  play: (clipId: string, frameCount: number, loop: boolean) => void;
  pause: () => void;
  togglePlay: (clipId: string, frameCount: number, loop: boolean) => void;
  scrub: (clipId: string, index: number, frameCount: number) => void;
  stepBy: (clipId: string, delta: number, frameCount: number, loop: boolean) => void;
  applyTick: (clipId: string, result: ClockStepResult, displayedFrameHash: string | null) => void;
  updateClock: (clock: PreviewClock) => void;
  resetClock: () => void;
  setDisplayedFrame: (hash: string | null) => void;
  setBackground: (background: PreviewBackdrop) => void;
  setZoom: (zoom: PreviewZoom) => void;
  setShowGuides: (show: boolean) => void;
  reset: () => void;
}

export type PreviewFlowStore = PreviewFlowState & PreviewFlowActions;

function initialState(): PreviewFlowState {
  return {
    clipId: null,
    frameIndex: 0,
    playing: false,
    clock: createPreviewClock(),
    displayedFrameHash: null,
    background: 'checker',
    zoom: 'fit',
    showGuides: false,
  };
}

export const usePreviewFlow = create<PreviewFlowStore>((set, get) => ({
  ...initialState(),
  syncClip(clipId, frameCount) {
    const state = get();
    if (!clipId || frameCount <= 0) {
      if (state.clipId !== null || state.frameIndex !== 0 || state.playing || state.displayedFrameHash !== null) {
        set({ clipId: null, frameIndex: 0, playing: false, clock: createPreviewClock(), displayedFrameHash: null });
      }
      return;
    }
    if (state.clipId !== clipId) {
      set({ clipId, frameIndex: 0, clock: createPreviewClock() });
      return;
    }
    const clamped = clampFrameIndex(state.frameIndex, frameCount);
    if (clamped !== state.frameIndex) {
      set({ frameIndex: clamped, clock: createPreviewClock() });
    }
  },
  play(clipId, frameCount, loop) {
    if (frameCount <= 0) {
      set({ playing: false, clock: createPreviewClock() });
      return;
    }
    const state = get();
    const baseIndex = state.clipId === clipId ? clampFrameIndex(state.frameIndex, frameCount) : 0;
    const startIndex = !loop && baseIndex >= frameCount - 1 ? 0 : baseIndex;
    set({
      clipId,
      frameIndex: startIndex,
      playing: true,
      clock: createPreviewClock(),
    });
  },
  pause() {
    set({ playing: false, clock: createPreviewClock() });
  },
  togglePlay(clipId, frameCount, loop) {
    if (get().playing) {
      get().pause();
    } else {
      get().play(clipId, frameCount, loop);
    }
  },
  scrub(clipId, index, frameCount) {
    const next = clampFrameIndex(index, frameCount);
    set({
      clipId,
      frameIndex: next,
      playing: false,
      clock: createPreviewClock(),
    });
  },
  stepBy(clipId, delta, frameCount, loop) {
    if (frameCount <= 0) return;
    const state = get();
    const current = state.clipId === clipId ? clampFrameIndex(state.frameIndex, frameCount) : 0;
    const raw = current + delta;
    const next = loop ? ((raw % frameCount) + frameCount) % frameCount : clampFrameIndex(raw, frameCount);
    set({
      clipId,
      frameIndex: next,
      playing: false,
      clock: createPreviewClock(),
    });
  },
  applyTick(clipId, result, displayedFrameHash) {
    set({
      clipId,
      frameIndex: result.frameIndex,
      playing: result.playing,
      clock: result.clock,
      displayedFrameHash,
    });
  },
  updateClock(clock) {
    set({ clock });
  },
  resetClock() {
    set({ clock: createPreviewClock() });
  },
  setDisplayedFrame(hash) {
    if (get().displayedFrameHash !== hash) set({ displayedFrameHash: hash });
  },
  setBackground: (background) => set({ background }),
  setZoom: (zoom) => set({ zoom }),
  setShowGuides: (showGuides) => set({ showGuides }),
  reset: () => set(initialState()),
}));
