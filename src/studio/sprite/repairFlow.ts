import { create } from 'zustand';
import type { Box, RgbaImage } from '../../shared/image/rgba';
import type { BinaryMaskInspection } from '../../shared/pipeline/repair';
import { idleGeneration, type GenerationState } from './failure';

export const DEFAULT_REPAIR_PROMPT =
  'Redraw only the masked frame so the pose, proportions, palette, and ground line match the rest of the strip.';

export type RepairLocalWork = 'mask' | 'local-edit';

export interface MaskPreviewState {
  stripAssetId: string;
  stripHash: string;
  cellIndex: number;
  box: Box;
  image: RgbaImage;
  hash: string;
  inspection: BinaryMaskInspection;
}

/** What Google sent back when it could not be committed as a repair; kept so a paid image is never lost. */
export interface ReturnedRepair {
  width: number;
  height: number;
  mimeType: string;
  bytes: Uint8Array<ArrayBuffer>;
}

/** Facts about the last assembled repair request (never pixels, never the key). */
export interface RepairRequestSummary {
  prompt: string;
  stripAssetId: string;
  stripHash: string;
  stripWidth: number;
  stripHeight: number;
  cellIndex: number;
  box: Box;
  maskHash: string;
  maskInspection: BinaryMaskInspection;
  includeAnchor: boolean;
  anchorHash: string | null;
  imageSize: string;
  background: string | null;
  mimeType: string;
  thinkingLevel: string;
  referenceCount: number;
  estimatedCostUsd: number;
}

interface RepairFlowState {
  selectedStripId: string | null;
  selectedCellIndex: number | null;
  prompt: string;
  includeAnchor: boolean;
  busy: RepairLocalWork | null;
  localError: string | null;
  promptNotice: string | null;
  notice: string | null;
  maskPreview: MaskPreviewState | null;
  lastRequest: RepairRequestSummary | null;
  returned: ReturnedRepair | null;
  generation: GenerationState;
  setSelection: (stripAssetId: string | null, cellIndex: number | null) => void;
  setPrompt: (prompt: string) => void;
  setIncludeAnchor: (include: boolean) => void;
  dismissLocalError: () => void;
  dismissNotice: () => void;
  dismissFailure: () => void;
  reset: () => void;
}

export const useRepairFlow = create<RepairFlowState>((set) => ({
  selectedStripId: null,
  selectedCellIndex: null,
  prompt: DEFAULT_REPAIR_PROMPT,
  includeAnchor: true,
  busy: null,
  localError: null,
  promptNotice: null,
  notice: null,
  maskPreview: null,
  lastRequest: null,
  returned: null,
  generation: idleGeneration(),
  setSelection: (selectedStripId, selectedCellIndex) =>
    set({ selectedStripId, selectedCellIndex, localError: null, promptNotice: null }),
  setPrompt: (prompt) => set({ prompt, promptNotice: null }),
  setIncludeAnchor: (includeAnchor) => set({ includeAnchor }),
  dismissLocalError: () => set({ localError: null }),
  dismissNotice: () => set({ notice: null }),
  dismissFailure: () =>
    set((state) => ({
      returned: null,
      generation: {
        ...state.generation,
        failure: null,
        status: state.generation.status === 'failed' ? 'idle' : state.generation.status,
      },
    })),
  reset: () =>
    set({
      selectedStripId: null,
      selectedCellIndex: null,
      busy: null,
      localError: null,
      promptNotice: null,
      notice: null,
      maskPreview: null,
      lastRequest: null,
      returned: null,
      generation: idleGeneration(),
    }),
}));
