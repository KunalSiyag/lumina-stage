import { create } from 'zustand';
import type { Box } from '../../shared/image/rgba';
import {
  cloneBox,
  cloneBoxes,
  createDefaultBox,
  deleteBoxAt,
  reorderBoxes,
  updateBoxField,
} from './boxOps';

export type EditorTarget =
  | { kind: 'strip'; stripAssetId: string }
  | { kind: 'clip'; clipId: string; stripAssetId: string };

export type EditorTool = 'select' | 'draw';
export type EditorBusy = 'apply' | 'align' | 'clip' | 'upload-frame';

interface EditorFlowState {
  target: EditorTarget | null;
  /** True once draftBoxes was populated from a ready slice, so deleting every box does not resurrect old boxes. */
  hydrated: boolean;
  draftBoxes: Box[];
  selectedIndex: number | null;
  tool: EditorTool;
  showGuides: boolean;
  busy: EditorBusy | null;
  error: string | null;
  notice: string | null;
  loadTarget: (target: EditorTarget | null, boxes: readonly Box[], hydrated?: boolean) => void;
  setTool: (tool: EditorTool) => void;
  setShowGuides: (show: boolean) => void;
  selectBox: (index: number | null) => void;
  addBox: (width: number, height: number) => void;
  addDrawnBox: (box: Box) => void;
  updateBox: (index: number, patch: Partial<Box>) => void;
  replaceBox: (index: number, box: Box) => void;
  deleteBox: (index: number) => void;
  reorderBox: (fromIndex: number, toIndex: number) => void;
  resetDraft: (boxes: readonly Box[]) => void;
  dismissError: () => void;
  dismissNotice: () => void;
  reset: () => void;
}

function initialState() {
  return {
    target: null as EditorTarget | null,
    hydrated: false,
    draftBoxes: [] as Box[],
    selectedIndex: null as number | null,
    tool: 'select' as EditorTool,
    showGuides: true,
    busy: null as EditorBusy | null,
    error: null as string | null,
    notice: null as string | null,
  };
}

/** Transient state of the Slice & Align step (manual box drafts, selection, canvas tool, worker status). */
export const useEditorFlow = create<EditorFlowState>((set) => ({
  ...initialState(),
  loadTarget(target, boxes, hydrated = true) {
    const next = cloneBoxes(boxes);
    set({
      target,
      hydrated,
      draftBoxes: next,
      selectedIndex: next.length > 0 ? 0 : null,
      tool: 'select',
      error: null,
      notice: null,
    });
  },
  setTool: (tool) => set({ tool }),
  setShowGuides: (showGuides) => set({ showGuides }),
  selectBox: (selectedIndex) => set({ selectedIndex }),
  addBox(width, height) {
    set((state) => {
      const box = createDefaultBox(state.draftBoxes, width, height);
      const draftBoxes = [...cloneBoxes(state.draftBoxes), box];
      return { draftBoxes, selectedIndex: draftBoxes.length - 1, error: null };
    });
  },
  addDrawnBox(box) {
    set((state) => {
      const draftBoxes = [...cloneBoxes(state.draftBoxes), cloneBox(box)];
      return { draftBoxes, selectedIndex: draftBoxes.length - 1, tool: 'select', error: null };
    });
  },
  updateBox(index, patch) {
    set((state) => ({
      draftBoxes: updateBoxField(state.draftBoxes, index, patch),
      selectedIndex: index,
      error: null,
    }));
  },
  replaceBox(index, box) {
    set((state) => {
      if (index < 0 || index >= state.draftBoxes.length) return state;
      const draftBoxes = state.draftBoxes.map((entry, i) => (i === index ? cloneBox(box) : cloneBox(entry)));
      return { draftBoxes, selectedIndex: index, error: null };
    });
  },
  deleteBox(index) {
    set((state) => {
      if (index < 0 || index >= state.draftBoxes.length) return state;
      const draftBoxes = deleteBoxAt(state.draftBoxes, index);
      let selectedIndex = state.selectedIndex;
      if (draftBoxes.length === 0) selectedIndex = null;
      else if (selectedIndex === index) selectedIndex = Math.min(index, draftBoxes.length - 1);
      else if (selectedIndex !== null && selectedIndex > index) selectedIndex -= 1;
      return { draftBoxes, selectedIndex, error: null };
    });
  },
  reorderBox(fromIndex, toIndex) {
    set((state) => {
      if (
        fromIndex < 0 ||
        fromIndex >= state.draftBoxes.length ||
        toIndex < 0 ||
        toIndex >= state.draftBoxes.length ||
        fromIndex === toIndex
      ) {
        return state;
      }
      const draftBoxes = reorderBoxes(state.draftBoxes, fromIndex, toIndex);
      let selectedIndex = state.selectedIndex;
      if (selectedIndex === fromIndex) selectedIndex = toIndex;
      else if (selectedIndex !== null) {
        if (fromIndex < selectedIndex && selectedIndex <= toIndex) selectedIndex -= 1;
        else if (toIndex <= selectedIndex && selectedIndex < fromIndex) selectedIndex += 1;
      }
      return { draftBoxes, selectedIndex, error: null };
    });
  },
  resetDraft(boxes) {
    const next = cloneBoxes(boxes);
    set({ draftBoxes: next, selectedIndex: next.length > 0 ? 0 : null, error: null });
  },
  dismissError: () => set({ error: null }),
  dismissNotice: () => set({ notice: null }),
  reset: () => set(initialState()),
}));
