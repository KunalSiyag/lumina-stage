import { create } from 'zustand';
import { idleGeneration, type GenerationFailure, type GenerationState } from './failure';

export { idleGeneration, type GenerationAttempt, type GenerationState, type GenerationStatus } from './failure';

/** The anchor step's failure is the shared generation failure. */
export type AnchorFailure = GenerationFailure;

export const DEFAULT_ANCHOR_PROMPT = 'A cheerful red panda explorer with a green scarf, round glasses and a small canvas backpack';

export type LocalWork = 'sample' | 'sample-project' | 'upload';


interface AnchorFlowState {
  /** A local import (sample or upload) that is being decoded. */
  busy: LocalWork | null;
  importError: string | null;
  /** The notice under the prompt, for example an empty prompt. */
  promptNotice: string | null;
  prompt: string;
  generation: GenerationState;
  setPrompt: (prompt: string) => void;
  dismissImportError: () => void;
  dismissFailure: () => void;
  /** A new project begins: forget this project's errors and attempts, keep the prompt text. */
  reset: () => void;
}

/** Transient state of the anchor step. The approved anchor itself lives in the sprite store. */
export const useAnchorFlow = create<AnchorFlowState>((set) => ({
  busy: null,
  importError: null,
  promptNotice: null,
  prompt: DEFAULT_ANCHOR_PROMPT,
  generation: idleGeneration(),
  setPrompt: (prompt) => set({ prompt, promptNotice: null }),
  dismissImportError: () => set({ importError: null }),
  dismissFailure: () =>
    set((state) => ({ generation: { ...state.generation, failure: null, status: state.generation.status === 'failed' ? 'idle' : state.generation.status } })),
  reset: () => set({ importError: null, promptNotice: null, generation: idleGeneration() }),
}));
