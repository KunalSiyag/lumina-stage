import { create } from 'zustand';

interface UiState {
  keyPanelOpen: boolean;
  openKeyPanel: () => void;
  closeKeyPanel: () => void;
}

export const useUi = create<UiState>((set) => ({
  keyPanelOpen: false,
  openKeyPanel: () => set({ keyPanelOpen: true }),
  closeKeyPanel: () => set({ keyPanelOpen: false }),
}));
