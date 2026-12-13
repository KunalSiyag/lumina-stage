import { create } from 'zustand';
import {
  GeminiError,
  buildAnchorRequest,
  describeGeminiError,
  estimateCostUsd,
  generate,
  type GeminiErrorKind,
} from '../../shared/gemini';

export const DEFAULT_TEST_PROMPT = 'A friendly fox mechanic with round goggles, a tool belt and a wrench';

/** What one test call is expected to cost before it is sent. */
export function testGenerationCostUsd(): number {
  return estimateCostUsd({ imageSize: '1K', referenceCount: 0 });
}

export interface TestFailure {
  kind: GeminiErrorKind;
  status: number | null;
  code: string | null;
  message: string;
}

type TestStatus = 'idle' | 'running' | 'done' | 'error';

interface TestGenerationState {
  status: TestStatus;
  failure: TestFailure | null;
  /** Data URL of the returned image; only ever set from a real response. */
  image: string | null;
  chargedUsd: number | null;
  run: (prompt: string) => Promise<void>;
  /** Forgets the last result, for example when the key it was made with changes. A running call is left alone. */
  reset: () => void;
}

export const useTestGeneration = create<TestGenerationState>((set, get) => ({
  status: 'idle',
  failure: null,
  image: null,
  chargedUsd: null,
  reset() {
    if (get().status === 'running') return;
    set({ status: 'idle', failure: null, image: null, chargedUsd: null });
  },
  async run(prompt) {
    if (get().status === 'running') return;
    set({ status: 'running', failure: null, image: null, chargedUsd: null });
    try {
      const result = await generate(buildAnchorRequest({ prompt }));
      const first = result.images[0];
      if (!first) throw new GeminiError('no_image', 'The response carried no image.', { code: 'no_image' });
      set({
        status: 'done',
        image: `data:${first.mimeType};base64,${first.data}`,
        chargedUsd: result.ledger.chargedCostUsd,
      });
    } catch (error) {
      const failure =
        error instanceof GeminiError
          ? error
          : new GeminiError('network', `Unexpected failure: ${error instanceof Error ? error.message : String(error)}`, {
              code: 'network',
            });
      set({
        status: 'error',
        failure: {
          kind: failure.kind,
          status: failure.status,
          code: failure.code,
          message: describeGeminiError(failure),
        },
      });
    }
  },
}));
