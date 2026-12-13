import { create } from 'zustand';
import type { GeminiErrorKind } from '../../shared/gemini';

export const DEFAULT_ANCHOR_PROMPT = 'A cheerful red panda explorer with a green scarf, round glasses and a small canvas backpack';

export type LocalWork = 'sample' | 'sample-project' | 'upload';

export interface AnchorFailure {
  kind: GeminiErrorKind;
  status: number | null;
  code: string | null;
  /** What the page says: honest about the cause and about what was and was not sent. */
  message: string;
  /** The text Google returned, when it returned one. */
  upstreamMessage: string | null;
  /** True for the Free-Tier "limit: 0" quota body. */
  noPaidAccess: boolean;
}

export interface GenerationAttempt {
  operation: 'anchor';
  at: number;
  /** `ok` or the GeminiError kind. */
  outcome: 'ok' | GeminiErrorKind;
  status: number | null;
  code: string | null;
  /** False for `missing_key` and `busy`: nothing was sent, so the ledger has no entry. */
  reachedNetwork: boolean;
}

export type GenerationStatus = 'idle' | 'running' | 'succeeded' | 'failed';

export interface GenerationState {
  status: GenerationStatus;
  /** How many times Generate or Regenerate was pressed with a usable prompt. */
  attempts: number;
  lastPrompt: string | null;
  startedAt: number | null;
  finishedAt: number | null;
  failure: AnchorFailure | null;
  log: GenerationAttempt[];
}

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

export function idleGeneration(): GenerationState {
  return { status: 'idle', attempts: 0, lastPrompt: null, startedAt: null, finishedAt: null, failure: null, log: [] };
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
