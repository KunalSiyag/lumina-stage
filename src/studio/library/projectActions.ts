import { create } from 'zustand';
import {
  StoreError,
  deleteProject,
  listAssets,
  loadProject,
  restoreActiveProject,
  saveProject,
  setActiveProjectId,
  type Project,
} from '../../shared/store';
import { resolveBoxes } from '../../shared/pipeline/slice';
import { currentRoute, hrefFor, parseRoute } from '../router';
import type { SampleSpriteProject } from '../samples/sampleProject';
import { useAnchorFlow } from '../sprite/anchorFlow';
import { useEditorFlow } from '../sprite/editorFlow';
import { useExportFlow } from '../sprite/exportFlow';
import { messageOf } from '../sprite/failure';
import { useLedgerStore } from '../sprite/ledgerStore';
import { usePixelFlow } from '../sprite/pixelFlow';
import { usePreviewFlow } from '../sprite/previewFlow';
import { useRepairFlow } from '../sprite/repairFlow';
import { useRepairHistory } from '../sprite/repairHistory';
import { useSprite } from '../sprite/spriteStore';
import { useStripFlow } from '../sprite/stripFlow';
import type { AnchorStats, WizardStepId } from '../sprite/types';
import { studioDatabaseExists } from './dbProbe';
import { useLibrary } from './libraryStore';
import { decodeLoadedProject, encodeSpriteProject } from './projectCodec';
import type { HydratedSpriteProject } from './types';

interface PersistenceState {
  saving: boolean;
  loading: boolean;
  bootstrapped: boolean;
  error: string | null;
  notice: string | null;
  noticeProjectId: string | null;
  lastSavedAt: number | null;
  missingAssetIds: string[];
  routeMissingId: string | null;
  routeErrorId: string | null;
  bootAttemptedRouteId: string | null;
  dismissNotice: () => void;
  dismissError: () => void;
  reset: () => void;
}

function initialPersistence() {
  return {
    saving: false,
    loading: false,
    bootstrapped: false,
    error: null as string | null,
    notice: null as string | null,
    noticeProjectId: null as string | null,
    lastSavedAt: null as number | null,
    missingAssetIds: [] as string[],
    routeMissingId: null as string | null,
    routeErrorId: null as string | null,
    bootAttemptedRouteId: null as string | null,
  };
}

let bootstrapFlight: Promise<void> | null = null;
let projectOpSeq = 0;
let activeLoadSeq: number | null = null;
let lastSeenRoutePath = '';
let hashGuardInstalled = false;

function syncObservedRoute(): void {
  if (typeof window === 'undefined') return;
  lastSeenRoutePath = currentRoute().path;
}

function ensureHashNavigationGuard(): void {
  if (hashGuardInstalled || typeof window === 'undefined') return;
  hashGuardInstalled = true;
  syncObservedRoute();
  window.addEventListener('hashchange', () => {
    const nextPath = currentRoute().path;
    if (nextPath === lastSeenRoutePath) return;
    lastSeenRoutePath = nextPath;
    // External navigation (Back/Forward, nav link, deep link) supersedes in-flight async work.
    projectOpSeq += 1;
    if (activeLoadSeq !== null) {
      activeLoadSeq = null;
      useProjectPersistence.setState({ loading: false });
      useLibrary.setState({ busyProjectId: null });
    }
  });
}

function navigateHash(hash: string): void {
  ensureHashNavigationGuard();
  lastSeenRoutePath = parseRoute(hash).path;
  if (window.location.hash === hash) return;
  window.location.hash = hash;
}

/** Monotonic epoch for project-switching and navigation work; incremented on every transition. */
export function getProjectOpSeq(): number {
  return projectOpSeq;
}

export function isCurrentProjectOp(seq: number): boolean {
  return seq === projectOpSeq;
}

/** Begins a new project transition, superseding any older in-flight open, restore, sample, or reset work. */
export function beginProjectTransition(): number {
  ensureHashNavigationGuard();
  syncObservedRoute();
  projectOpSeq += 1;
  if (activeLoadSeq !== null) {
    activeLoadSeq = null;
    useProjectPersistence.setState({ loading: false });
    useLibrary.setState({ busyProjectId: null });
  }
  return projectOpSeq;
}

/** Persistence status for the Sprite Generator's active project (saving, loading, notices, errors). */
export const useProjectPersistence = create<PersistenceState>((set) => ({
  ...initialPersistence(),
  dismissNotice: () => set({ notice: null, noticeProjectId: null }),
  dismissError: () => set({ error: null }),
  reset() {
    bootstrapFlight = null;
    projectOpSeq += 1;
    activeLoadSeq = null;
    syncObservedRoute();
    set(initialPersistence());
  },
}));

function resetStepFlows(): void {
  useStripFlow.getState().reset();
  useEditorFlow.getState().reset();
  usePreviewFlow.getState().reset();
  useRepairFlow.getState().reset();
  useRepairHistory.getState().reset();
  usePixelFlow.getState().reset();
  useExportFlow.getState().reset();
}

function applyHydratedProject(hydrated: HydratedSpriteProject, overrideStep?: WizardStepId): void {
  const { state, slices, editorTarget, previewView, missingAssetIds } = hydrated;
  useAnchorFlow.getState().reset();
  resetStepFlows();

  useSprite.getState().hydrateProject(overrideStep ? { ...state, step: overrideStep } : state);
  useStripFlow.setState({ slices });
  const activeClip = state.clips.find((entry) => entry.id === state.preview.activeClipId) ?? state.clips[0] ?? null;
  const maxFrame = Math.max(0, (activeClip?.frames.length ?? 1) - 1);
  const restoredFrameIndex = Math.min(Math.max(0, previewView.frameIndex ?? 0), maxFrame);
  usePreviewFlow.setState({
    clipId: state.preview.activeClipId,
    frameIndex: restoredFrameIndex,
    playing: false,
    background: previewView.background,
    zoom: previewView.zoom,
    showGuides: previewView.showGuides,
  });

  if (editorTarget) {
    if (editorTarget.kind === 'clip') {
      const clip = state.clips.find((entry) => entry.id === editorTarget.clipId);
      if (clip) {
        useEditorFlow.getState().loadTarget(editorTarget, resolveBoxes(clip.boxes, clip.manualBoxes), true);
      }
    } else {
      const slice = slices[editorTarget.stripAssetId];
      if (slice?.result) {
        useEditorFlow.getState().loadTarget(editorTarget, resolveBoxes(slice.result.boxes, slice.manualBoxes), true);
      }
    }
  }

  useProjectPersistence.setState({
    error: null,
    notice: null,
    noticeProjectId: null,
    lastSavedAt: state.updatedAt,
    missingAssetIds,
    routeMissingId: null,
    routeErrorId: null,
    bootAttemptedRouteId: null,
  });
}

/** Saves the Sprite Generator's current project into IndexedDB, pruning stale assets and setting it active. */
export async function saveCurrentProject(): Promise<Project | null> {
  const persistence = useProjectPersistence.getState();
  if (persistence.saving || persistence.loading) return null;

  ensureHashNavigationGuard();
  const originSeq = getProjectOpSeq();
  const sprite = useSprite.getState();
  const originProjectId = sprite.projectId;

  useProjectPersistence.setState({ saving: true, error: null, notice: null });
  try {
    const existingList = (await studioDatabaseExists()) ? await listAssets(originProjectId) : [];
    const existingMap = new Map(existingList.map((record) => [record.id, record]));
    const { background, zoom, showGuides, frameIndex, clipId } = usePreviewFlow.getState();
    const persistedFrameIndex = clipId === sprite.preview.activeClipId ? frameIndex : 0;
    const { project, assets } = await encodeSpriteProject(
      sprite,
      useStripFlow.getState().slices,
      { background, zoom, showGuides, frameIndex: persistedFrameIndex },
      useEditorFlow.getState().target,
      existingMap,
    );
    const stillEditingOrigin = isCurrentProjectOp(originSeq) && useSprite.getState().projectId === originProjectId;
    const saved = await saveProject(project, { assets, prune: true, makeActive: stillEditingOrigin });
    await useLibrary.getState().refresh();
    if (isCurrentProjectOp(originSeq) && useSprite.getState().projectId === originProjectId) {
      useProjectPersistence.setState({
        saving: false,
        lastSavedAt: saved.updatedAt,
        missingAssetIds: [],
        routeMissingId: null,
        routeErrorId: null,
        noticeProjectId: saved.id,
        notice: `Saved "${saved.name}" to Project Library.`,
      });
      useSprite.getState().markSaved({ name: saved.name, createdAt: saved.createdAt, updatedAt: saved.updatedAt });
    }
    return saved;
  } catch (error) {
    if (isCurrentProjectOp(originSeq) && useSprite.getState().projectId === originProjectId) {
      useProjectPersistence.setState({ error: messageOf(error) });
    }
    return null;
  } finally {
    useProjectPersistence.setState({ saving: false });
  }
}

export interface OpenProjectResult {
  ok: boolean;
  notFound: boolean;
  cancelled?: boolean;
  missingAssetIds: string[];
}

/** Loads a saved project from IndexedDB into the Sprite Generator and marks it active. */
export async function openSavedProject(
  projectId: string,
  options: { navigate?: boolean; makeActive?: boolean; step?: WizardStepId } = {},
): Promise<OpenProjectResult> {
  const seq = beginProjectTransition();
  activeLoadSeq = seq;
  useProjectPersistence.setState({
    loading: true,
    error: null,
    notice: null,
    noticeProjectId: null,
    routeMissingId: null,
    routeErrorId: null,
  });
  useLibrary.setState({ busyProjectId: projectId });
  try {
    if (!(await studioDatabaseExists())) {
      if (!isCurrentProjectOp(seq)) return { ok: false, notFound: false, cancelled: true, missingAssetIds: [] };
      useProjectPersistence.setState({ routeMissingId: projectId });
      return { ok: false, notFound: true, missingAssetIds: [] };
    }
    if (!isCurrentProjectOp(seq)) return { ok: false, notFound: false, cancelled: true, missingAssetIds: [] };
    const loaded = await loadProject(projectId);
    if (!isCurrentProjectOp(seq)) return { ok: false, notFound: false, cancelled: true, missingAssetIds: [] };
    if (!loaded) {
      useProjectPersistence.setState({ routeMissingId: projectId });
      return { ok: false, notFound: true, missingAssetIds: [] };
    }
    const hydrated = await decodeLoadedProject(loaded);
    if (!isCurrentProjectOp(seq)) return { ok: false, notFound: false, cancelled: true, missingAssetIds: [] };
    if (options.makeActive !== false) {
      await setActiveProjectId(projectId).catch(() => undefined);
      if (!isCurrentProjectOp(seq)) return { ok: false, notFound: false, cancelled: true, missingAssetIds: [] };
    }
    await useLibrary.getState().refresh();
    if (!isCurrentProjectOp(seq)) return { ok: false, notFound: false, cancelled: true, missingAssetIds: [] };

    if (options.navigate) {
      navigateHash(hrefFor(`/sprites/${encodeURIComponent(projectId)}`));
    }
    applyHydratedProject(hydrated, options.step);
    return { ok: true, notFound: false, missingAssetIds: hydrated.missingAssetIds };
  } catch (error) {
    if (!isCurrentProjectOp(seq)) return { ok: false, notFound: false, cancelled: true, missingAssetIds: [] };
    if (error instanceof StoreError && error.kind === 'unavailable') {
      useProjectPersistence.setState({ routeMissingId: projectId });
      return { ok: false, notFound: true, missingAssetIds: [] };
    }
    useProjectPersistence.setState({ error: messageOf(error), routeErrorId: projectId });
    return { ok: false, notFound: false, missingAssetIds: [] };
  } finally {
    if (activeLoadSeq === seq) {
      activeLoadSeq = null;
      useProjectPersistence.setState({ loading: false });
      useLibrary.setState({ busyProjectId: null });
    }
  }
}

/** Restores the active saved project from IndexedDB on app start / reload, if one is stored. */
export async function restoreActiveSavedProject(expectedSeq?: number): Promise<boolean> {
  const seq = expectedSeq ?? beginProjectTransition();
  if (!isCurrentProjectOp(seq)) return false;

  activeLoadSeq = seq;
  useProjectPersistence.setState({ loading: true, error: null });
  try {
    if (!(await studioDatabaseExists())) return false;
    if (!isCurrentProjectOp(seq)) return false;
    const loaded = await restoreActiveProject();
    if (!isCurrentProjectOp(seq) || !loaded) return false;
    const hydrated = await decodeLoadedProject(loaded);
    if (!isCurrentProjectOp(seq)) return false;
    applyHydratedProject(hydrated);
    return true;
  } catch (error) {
    if (!isCurrentProjectOp(seq)) return false;
    if (error instanceof StoreError && error.kind === 'unavailable') return false;
    useProjectPersistence.setState({ error: messageOf(error) });
    return false;
  } finally {
    if (activeLoadSeq === seq) {
      activeLoadSeq = null;
      useProjectPersistence.setState({ loading: false });
    }
  }
}

/**
 * Commits a newly built full sample project into the editor while keeping the bare `#/sprites`
 * route and IndexedDB active saved project id synchronized. Aborts if superseded by a later navigation.
 */
export async function commitAdoptedSampleProject(
  seq: number,
  sample: SampleSpriteProject,
  anchorStats: AnchorStats,
): Promise<boolean> {
  if (!isCurrentProjectOp(seq)) return false;
  if (await studioDatabaseExists()) {
    if (!isCurrentProjectOp(seq)) return false;
    await setActiveProjectId(null).catch(() => undefined);
    if (!isCurrentProjectOp(seq)) return false;
    await useLibrary.getState().refresh();
    if (!isCurrentProjectOp(seq)) return false;
  }
  if (currentRoute().name === 'sprites' && currentRoute().params.projectId) {
    navigateHash(hrefFor('/sprites'));
  }
  resetStepFlows();
  useProjectPersistence.setState({
    loading: false,
    error: null,
    notice: null,
    noticeProjectId: null,
    lastSavedAt: null,
    missingAssetIds: [],
    routeMissingId: null,
    routeErrorId: null,
    bootAttemptedRouteId: null,
  });
  useLibrary.setState({ activeProjectId: null, busyProjectId: null });
  useSprite.getState().adoptSampleProject(sample, anchorStats);
  return true;
}

/** Deletes exactly one saved project (and its assets). Resets the editor only if that deleted project was open. */
export async function deleteSavedProject(projectId: string): Promise<boolean> {
  if (useLibrary.getState().deletingProjectId !== null) return false;
  useLibrary.setState({ deletingProjectId: projectId, error: null });
  try {
    const result = await deleteProject(projectId);
    if (useSprite.getState().projectId === projectId) {
      beginProjectTransition();
      if (currentRoute().name === 'sprites' && currentRoute().params.projectId === projectId) {
        navigateHash(hrefFor('/sprites'));
      }
      useSprite.getState().reset();
      useAnchorFlow.getState().reset();
      resetStepFlows();
      useProjectPersistence.setState({
        lastSavedAt: null,
        missingAssetIds: [],
        notice: null,
        noticeProjectId: null,
        error: null,
        routeMissingId: null,
        routeErrorId: null,
        bootAttemptedRouteId: null,
      });
    }
    await useLibrary.getState().refresh();
    return result.deleted;
  } catch (error) {
    useLibrary.setState({ error: messageOf(error) });
    return false;
  } finally {
    useLibrary.setState({ deletingProjectId: null });
  }
}

/** Starts a fresh blank project with a new id without deleting anything saved in IndexedDB. */
export async function startNewProject(options: { navigate?: boolean } = {}): Promise<void> {
  const seq = beginProjectTransition();
  if (options.navigate) {
    navigateHash(hrefFor('/sprites'));
  }
  useSprite.getState().reset();
  useAnchorFlow.getState().reset();
  resetStepFlows();
  useProjectPersistence.setState({
    loading: false,
    error: null,
    notice: null,
    noticeProjectId: null,
    lastSavedAt: null,
    missingAssetIds: [],
    routeMissingId: null,
    routeErrorId: null,
    bootAttemptedRouteId: null,
  });
  useLibrary.setState({ activeProjectId: null, busyProjectId: null });
  if (await studioDatabaseExists()) {
    if (!isCurrentProjectOp(seq)) return;
    await setActiveProjectId(null).catch(() => undefined);
    if (!isCurrentProjectOp(seq)) return;
  }
  if (!isCurrentProjectOp(seq)) return;
  await useLibrary.getState().refresh();
}

/**
 * Runs once on app start before `window.__studio.ready` flips true: loads the Project Library index
 * and restores either the project named by `#/sprites/<id>` (if stored) or the active saved project.
 */
export function bootstrapStudioProjects(routeProjectId?: string): Promise<void> {
  if (useProjectPersistence.getState().bootstrapped) return Promise.resolve();
  if (bootstrapFlight) return bootstrapFlight;

  ensureHashNavigationGuard();
  syncObservedRoute();
  const bootSeq = getProjectOpSeq();

  bootstrapFlight = (async () => {
    let attemptedRouteId: string | null = null;
    try {
      await useLibrary.getState().refresh();
      if (!isCurrentProjectOp(bootSeq)) return;

      if (routeProjectId && routeProjectId !== useSprite.getState().projectId) {
        const result = await openSavedProject(routeProjectId, { makeActive: true });
        if (result.cancelled) return;
        attemptedRouteId = routeProjectId;
        if (result.notFound) {
          const fallbackSeq = getProjectOpSeq();
          await restoreActiveSavedProject(fallbackSeq);
          if (isCurrentProjectOp(fallbackSeq)) {
            useProjectPersistence.setState({ routeMissingId: routeProjectId });
          }
        }
      } else {
        await restoreActiveSavedProject(bootSeq);
      }
      await useLibrary.getState().refresh();
      await useLedgerStore.getState().refresh();
    } catch {
      // Unavailability or transient DB issues must never prevent the hub shell from becoming ready.
    } finally {
      const stillOnBootRoute =
        attemptedRouteId !== null &&
        currentRoute().name === 'sprites' &&
        currentRoute().params.projectId === attemptedRouteId;
      useProjectPersistence.setState({
        bootstrapped: true,
        bootAttemptedRouteId: stillOnBootRoute ? attemptedRouteId : null,
      });
      bootstrapFlight = null;
    }
  })();

  return bootstrapFlight;
}
