import { create } from 'zustand';
import { DEFAULT_ALIGNMENT, DEFAULT_PREVIEW } from '../../shared/store/projects';
import { newAssetId, newProjectId } from '../../shared/store/ids';
import type { AlignmentSettings } from '../../shared/store/types';
import type { SampleSpriteProject } from '../samples/sampleProject';
import { cloneBoxes, validateClipName } from './boxOps';
import type { AnchorCandidate, AnchorStats, EditorClip, SpriteProjectState, StripSource, WizardStepId } from './types';

export const DEFAULT_PROJECT_NAME = 'Untitled character';
const MAX_FPS = 60;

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
  /** Atomically updates all clips and their shared alignment cell so every clip stays consistent for preview and exports. */
  setClipsAndAlignment: (clips: EditorClip[], alignment: AlignmentSettings, activeClipId?: string | null) => void;
  /** Updates the alignment controls (horizontal mode, scale reference, padding, baseline offset). */
  setAlignmentSettings: (patch: Partial<Pick<AlignmentSettings, 'horizontal' | 'scaleReference' | 'padding' | 'baselineOffset'>>) => void;
  /** Selects the active clip for editing and preview; syncs preview fps/loop to that clip. */
  selectActiveClip: (clipId: string | null) => void;
  /** Renames a clip after checking export/store uniqueness rules. */
  renameClip: (clipId: string, name: string) => boolean;
  /** Updates a clip's fps and/or loop flag (and keeps preview synced if it is active). */
  updateClipPlayback: (clipId: string, patch: { fps?: number; loop?: boolean }) => boolean;
  /** Reorders clips in the project (the order sheets, tags and ZIP entries use). */
  reorderClip: (fromIndex: number, toIndex: number) => boolean;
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
  setClipsAndAlignment(clips, alignment, activeClipId) {
    set((state) => {
      const requested = activeClipId !== undefined ? activeClipId : state.preview.activeClipId;
      const active = (requested ? clips.find((clip) => clip.id === requested) : null) ?? clips[0] ?? null;
      return {
        clips,
        alignment: structuredClone(alignment),
        preview: active
          ? { activeClipId: active.id, fps: active.fps, loop: active.loop }
          : { ...state.preview, activeClipId: null },
        saved: false,
      };
    });
  },
  setAlignmentSettings(patch) {
    set((state) => ({
      alignment: {
        ...state.alignment,
        horizontal: patch.horizontal ?? state.alignment.horizontal,
        scaleReference: patch.scaleReference ?? state.alignment.scaleReference,
        padding: patch.padding ?? state.alignment.padding,
        baselineOffset: patch.baselineOffset ?? state.alignment.baselineOffset,
      },
      saved: false,
    }));
  },
  selectActiveClip(clipId) {
    const state = get();
    if (clipId === null) {
      set({ preview: { ...state.preview, activeClipId: null } });
      return;
    }
    const found = state.clips.find((clip) => clip.id === clipId);
    if (!found) return;
    set({ preview: { activeClipId: found.id, fps: found.fps, loop: found.loop } });
  },
  renameClip(clipId, name) {
    const state = get();
    const target = state.clips.find((clip) => clip.id === clipId);
    if (!target) return false;
    const error = validateClipName(name, state.clips.map((clip) => clip.name), target.name);
    if (error) return false;
    const trimmed = name.trim();
    set({
      clips: state.clips.map((clip) => (clip.id === clipId ? { ...clip, name: trimmed } : clip)),
      saved: false,
    });
    return true;
  },
  updateClipPlayback(clipId, patch) {
    const state = get();
    const target = state.clips.find((clip) => clip.id === clipId);
    if (!target) return false;
    const fps = patch.fps ?? target.fps;
    const loop = patch.loop ?? target.loop;
    if (!Number.isFinite(fps) || fps <= 0 || fps > MAX_FPS) return false;
    set({
      clips: state.clips.map((clip) => (clip.id === clipId ? { ...clip, fps, loop } : clip)),
      preview: state.preview.activeClipId === clipId ? { ...state.preview, fps, loop } : state.preview,
      saved: false,
    });
    return true;
  },
  reorderClip(fromIndex, toIndex) {
    const { clips } = get();
    if (fromIndex < 0 || fromIndex >= clips.length || toIndex < 0 || toIndex >= clips.length || fromIndex === toIndex) return false;
    const next = [...clips];
    const [moved] = next.splice(fromIndex, 1);
    next.splice(toIndex, 0, moved!);
    set({ clips: next, saved: false });
    return true;
  },
  adoptSampleProject(sample, anchorStats) {
    const baselineY = sample.alignment.cell ? sample.alignment.cell.h - 1 - sample.alignment.baselineOffset : undefined;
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
      clips: sample.clips.map((clip) => ({
        id: clip.id,
        name: clip.name,
        stripAssetId: clip.stripAssetId,
        requestedCount: clip.requestedCount,
        boxes: cloneBoxes(clip.boxes),
        manualBoxes: clip.manualBoxes ? cloneBoxes(clip.manualBoxes) : null,
        frameAssetIds: [...clip.frameAssetIds],
        fps: clip.fps,
        loop: clip.loop,
        frames: [...clip.frames],
        frameHashes: [...clip.frameHashes],
        scale: clip.scale,
        referenceHeight: clip.referenceHeight,
        baselineY,
      })),
      alignment: structuredClone(sample.alignment),
      preview: { ...sample.preview },
    }));
  },
  reset: () => set(emptyProject()),
}));
