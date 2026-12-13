import { create } from 'zustand';
import { DEFAULT_ALIGNMENT, DEFAULT_PREVIEW } from '../../shared/store/projects';
import { newAssetId, newProjectId } from '../../shared/store/ids';
import type { SampleSpriteProject } from '../samples/sampleProject';
import type { AnchorCandidate, AnchorStats, SpriteProjectState, WizardStepId } from './types';

export const DEFAULT_PROJECT_NAME = 'Untitled character';

interface SpriteActions {
  setName: (name: string) => void;
  setStep: (step: WizardStepId) => void;
  /** Shows an image as the anchor candidate. The approved anchor is not touched. */
  stageCandidate: (candidate: AnchorCandidate) => void;
  discardCandidate: () => void;
  /** Makes the candidate the one approved anchor, replacing any earlier one. Returns false when there is no candidate. */
  approveCandidate: () => boolean;
  /** Replaces the project in progress with the full sample sprite project (anchor, strips, clips, alignment). */
  adoptSampleProject: (sample: SampleSpriteProject, anchorStats: AnchorStats) => void;
  /** Starts a new, empty project with a fresh id. */
  reset: () => void;
}

export type SpriteStore = SpriteProjectState & SpriteActions;

function emptyProject(): SpriteProjectState {
  return {
    projectId: newProjectId(),
    name: DEFAULT_PROJECT_NAME,
    origin: 'new',
    saved: false,
    step: 'anchor',
    anchor: null,
    anchorApprovals: 0,
    candidate: null,
    strips: [],
    clips: [],
    alignment: structuredClone(DEFAULT_ALIGNMENT),
    preview: { ...DEFAULT_PREVIEW },
  };
}

/**
 * The one project the Sprite Generator is editing. Every step reads and writes this state, and
 * `projectId` is the id that anchor, strip and repair calls hand to the Gemini client so each ledger
 * entry links to this project. Nothing here is persisted yet; saving belongs to the project library.
 */
export const useSprite = create<SpriteStore>((set, get) => ({
  ...emptyProject(),
  setName: (name) => set({ name, saved: false }),
  setStep: (step) => set({ step }),
  stageCandidate: (candidate) => set({ candidate }),
  discardCandidate: () => set({ candidate: null }),
  approveCandidate() {
    const { candidate } = get();
    if (!candidate) return false;
    set((state) => ({
      anchor: { ...candidate, assetId: newAssetId(), approvedAt: Date.now() },
      candidate: null,
      anchorApprovals: state.anchorApprovals + 1,
      saved: false,
    }));
    return true;
  },
  adoptSampleProject(sample, anchorStats) {
    set((state) => ({
      projectId: sample.id,
      name: sample.name,
      origin: 'sample-project',
      saved: false,
      anchor: {
        source: 'sample-project',
        label: sample.anchor.sampleId,
        sampleId: sample.anchor.sampleId,
        image: sample.anchor.image,
        hash: sample.anchor.hash,
        stats: anchorStats,
        createdAt: Date.now(),
        assetId: sample.anchor.assetId,
        approvedAt: Date.now(),
      },
      anchorApprovals: state.anchorApprovals + 1,
      candidate: null,
      strips: sample.strips.map((strip) => ({ assetId: strip.assetId, sampleId: strip.sampleId, image: strip.image, hash: strip.hash })),
      clips: sample.clips,
      alignment: structuredClone(sample.alignment),
      preview: { ...sample.preview },
    }));
  },
  reset: () => set(emptyProject()),
}));
