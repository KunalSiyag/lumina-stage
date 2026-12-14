import { create } from 'zustand';
import { DEFAULT_ALIGNMENT, DEFAULT_PREVIEW } from '../../shared/store/projects';
import { newAssetId, newProjectId } from '../../shared/store/ids';
import type { SampleSpriteProject } from '../samples/sampleProject';
import type { AnchorCandidate, AnchorStats, SpriteProjectState, StripSource, WizardStepId } from './types';

export const DEFAULT_PROJECT_NAME = 'Untitled character';

interface SpriteActions {
  setName: (name: string) => void;
  setStep: (step: WizardStepId) => void;
  /** Shows an image as the anchor candidate. The approved anchor is not touched. */
  stageCandidate: (candidate: AnchorCandidate) => void;
  discardCandidate: () => void;
  /** Makes the candidate the one approved anchor, replacing any earlier one. Returns false when there is no candidate. */
  approveCandidate: () => boolean;
  /** Adds a strip to the project and makes it the active one. The strip's pixels are kept as given. */
  addStrip: (strip: StripSource) => void;
  selectStrip: (assetId: string) => void;
  /** Changes how many frames the strip should hold; the pixels and the slicer's boxes are untouched. Returns false for an unknown strip or a count below 1. */
  setStripRequestedCount: (assetId: string, count: number) => boolean;
  /** Removes a strip no clip is cut from. Returns false when the strip is unknown or a clip still uses it. */
  removeStrip: (assetId: string) => boolean;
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
    activeStripId: null,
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
  addStrip(strip) {
    set((state) => ({ strips: [...state.strips, strip], activeStripId: strip.assetId, saved: false }));
  },
  selectStrip(assetId) {
    if (get().strips.some((strip) => strip.assetId === assetId)) set({ activeStripId: assetId });
  },
  setStripRequestedCount(assetId, count) {
    if (!Number.isInteger(count) || count < 1 || !get().strips.some((strip) => strip.assetId === assetId)) return false;
    set((state) => ({
      strips: state.strips.map((strip) => (strip.assetId === assetId ? { ...strip, requestedCount: count } : strip)),
      saved: false,
    }));
    return true;
  },
  removeStrip(assetId) {
    const state = get();
    if (!state.strips.some((strip) => strip.assetId === assetId) || state.clips.some((clip) => clip.stripAssetId === assetId)) return false;
    const strips = state.strips.filter((strip) => strip.assetId !== assetId);
    set({ strips, activeStripId: state.activeStripId === assetId ? (strips.at(-1)?.assetId ?? null) : state.activeStripId, saved: false });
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
      strips: sample.strips.map((strip) => ({
        assetId: strip.assetId,
        sampleId: strip.sampleId,
        image: strip.image,
        hash: strip.hash,
        origin: 'sample-project' as const,
        label: strip.sampleId,
        requestedCount: sample.clips.find((clip) => clip.stripAssetId === strip.assetId)?.requestedCount ?? 4,
        createdAt: Date.now(),
      })),
      activeStripId: sample.strips[0]?.assetId ?? null,
      clips: sample.clips,
      alignment: structuredClone(sample.alignment),
      preview: { ...sample.preview },
    }));
  },
  reset: () => set(emptyProject()),
}));
