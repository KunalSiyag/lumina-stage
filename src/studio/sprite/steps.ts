import type { WizardStepId } from './types';

export interface WizardStepDef {
  id: WizardStepId;
  label: string;
  /** False until the step's own feature lands; the step is then shown but cannot be opened. */
  ready: boolean;
}

export const WIZARD_STEPS: readonly WizardStepDef[] = [
  { id: 'anchor', label: 'Anchor', ready: true },
  { id: 'strips', label: 'Strips', ready: true },
  { id: 'slice', label: 'Slice and align', ready: true },
  { id: 'preview', label: 'Preview', ready: true },
  { id: 'repair', label: 'Repair', ready: true },
  { id: 'pixel', label: 'Pixel pass', ready: true },
  { id: 'export', label: 'Export', ready: true },
];
