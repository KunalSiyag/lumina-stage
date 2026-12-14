import { create } from 'zustand';
import type { Box, RgbaImage } from '../../shared/image/rgba';
import type { AlphaStats } from '../../shared/pipeline/alpha';
import type { LayoutGuide } from '../../shared/pipeline/guide';
import type { SliceResult } from '../../shared/pipeline/slice';
import { idleGeneration, type GenerationState } from './failure';

export const DEFAULT_STRIP_PROMPT = 'A walk cycle: the character walks to the right';
export const DEFAULT_FRAME_COUNT = 4;

export type StripLocalWork = 'sample' | 'upload';

/** What the slicer (or manual box editor) found in one strip. The strip's own pixels are never part of this and never change. */
export interface SliceState {
  state: 'running' | 'ready' | 'failed';
  /** Original automatic slicer result, kept intact even when manual boxes override it. */
  result: SliceResult | null;
  /** Original automatic slicer frames, kept so Reset to automatic needs no re-slice. */
  autoFrames: RgbaImage[];
  autoFrameHashes: string[];
  /** Manual override applied verbatim (order included); null means automatic boxes are active. */
  manualBoxes: Box[] | null;
  /** Effective native-pixel cells in playback order (manual crops when set, else automatic). */
  frames: RgbaImage[];
  frameHashes: string[];
  /** Alpha census of the strip, to warn when it has no transparency. */
  alpha: AlphaStats | null;
  error: string | null;
}

export interface GuidePreview {
  guide: LayoutGuide;
  hash: string;
}

/** Facts about the last strip request that was assembled (never pixels, never the key). */
export interface StripRequestSummary {
  prompt: string;
  frameCount: number;
  imageSize: string;
  aspectRatio: string;
  background: string | null;
  mimeType: string;
  thinkingLevel: string;
  referenceCount: number;
  estimatedCostUsd: number;
  anchorHash: string;
  anchorWidth: number;
  anchorHeight: number;
  guideHash: string;
  guide: { width: number; height: number; cells: { x: number; w: number }[]; groundY: number; groundWidth: number };
}

interface StripFlowState {
  /** A local import (sample or upload) that is being decoded and sliced. */
  busy: StripLocalWork | null;
  importError: string | null;
  /** A plain note, for example that a sample strip was already in the project. */
  notice: string | null;
  promptNotice: string | null;
  prompt: string;
  frameCount: number;
  generation: GenerationState;
  slices: Record<string, SliceState>;
  guide: GuidePreview | null;
  lastRequest: StripRequestSummary | null;
  setPrompt: (prompt: string) => void;
  setFrameCount: (count: number) => void;
  dismissImportError: () => void;
  dismissNotice: () => void;
  dismissFailure: () => void;
  /** A new project begins: forget this project's strips' slices, errors and attempts, keep the prompt text. */
  reset: () => void;
}

/** Transient state of the strips step. The strips themselves live in the sprite store. */
export const useStripFlow = create<StripFlowState>((set) => ({
  busy: null,
  importError: null,
  notice: null,
  promptNotice: null,
  prompt: DEFAULT_STRIP_PROMPT,
  frameCount: DEFAULT_FRAME_COUNT,
  generation: idleGeneration(),
  slices: {},
  guide: null,
  lastRequest: null,
  setPrompt: (prompt) => set({ prompt, promptNotice: null }),
  setFrameCount: (frameCount) => set({ frameCount }),
  dismissImportError: () => set({ importError: null }),
  dismissNotice: () => set({ notice: null }),
  dismissFailure: () =>
    set((state) => ({ generation: { ...state.generation, failure: null, status: state.generation.status === 'failed' ? 'idle' : state.generation.status } })),
  reset: () =>
    set({ busy: null, importError: null, notice: null, promptNotice: null, generation: idleGeneration(), slices: {}, lastRequest: null }),
}));
