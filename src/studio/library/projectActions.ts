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
import { hrefFor } from '../router';
import { useAnchorFlow } from '../sprite/anchorFlow';
import { useEditorFlow } from '../sprite/editorFlow';
import { useExportFlow } from '../sprite/exportFlow';
import { messageOf } from '../sprite/failure';
import { useLedgerStore } from '../sprite/ledgerStore';
import { usePreviewFlow } from '../sprite/previewFlow';
import { useRepairFlow } from '../sprite/repairFlow';
import { useRepairHistory } from '../sprite/repairHistory';
import { useSprite } from '../sprite/spriteStore';
import { useStripFlow } from '../sprite/stripFlow';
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
  };
}

let bootstrapFlight: Promise<void> | null = null;

/** Persistence status for the Sprite Generator's active project (saving, loading, notices, errors). */
export const useProjectPersistence = create<PersistenceState>((set) => ({
  ...initialPersistence(),
  dismissNotice: () => set({ notice: null, noticeProjectId: null }),
  dismissError: () => set({ error: null }),
  reset() {
    bootstrapFlight = null;
    set(initialPersistence());
  },
}));

function applyHydratedProject(hydrated: HydratedSpriteProject): void {
  const { state, slices, editorTarget, previewView, missingAssetIds } = hydrated;
  useAnchorFlow.getState().reset();
  useStripFlow.getState().reset();
  useEditorFlow.getState().reset();
  usePreviewFlow.getState().reset();
  useRepairFlow.getState().reset();
  useRepairHistory.getState().reset();
  useExportFlow.getState().reset();

  useSprite.getState().hydrateProject(state);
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
  });
}

/** Saves the Sprite Generator's current project into IndexedDB, pruning stale assets and setting it active. */
export async function saveCurrentProject(): Promise<Project | null> {
  const persistence = useProjectPersistence.getState();
  if (persistence.saving || persistence.loading) return null;

  useProjectPersistence.setState({ saving: true, error: null, notice: null });
  try {
    const sprite = useSprite.getState();
    const existingList = (await studioDatabaseExists()) ? await listAssets(sprite.projectId) : [];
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
    const saved = await saveProject(project, { assets, prune: true, makeActive: true });
    await useLibrary.getState().refresh();
    useProjectPersistence.setState({
      saving: false,
      lastSavedAt: saved.updatedAt,
      missingAssetIds: [],
      routeMissingId: null,
      noticeProjectId: saved.id,
      notice: `Saved "${saved.name}" to Project Library.`,
    });
    useSprite.getState().markSaved({ name: saved.name, createdAt: saved.createdAt, updatedAt: saved.updatedAt });
    return saved;
  } catch (error) {
    useProjectPersistence.setState({ error: messageOf(error) });
    return null;
  } finally {
    useProjectPersistence.setState({ saving: false });
  }
}

export interface OpenProjectResult {
  ok: boolean;
  notFound: boolean;
  missingAssetIds: string[];
}

/** Loads a saved project from IndexedDB into the Sprite Generator and marks it active. */
export async function openSavedProject(
  projectId: string,
  options: { navigate?: boolean; makeActive?: boolean } = {},
): Promise<OpenProjectResult> {
  const persistence = useProjectPersistence.getState();
  if (persistence.saving || persistence.loading) return { ok: false, notFound: false, missingAssetIds: [] };

  useProjectPersistence.setState({ loading: true, error: null, notice: null });
  useLibrary.setState({ busyProjectId: projectId });
  try {
    if (!(await studioDatabaseExists())) {
      useProjectPersistence.setState({ routeMissingId: projectId });
      return { ok: false, notFound: true, missingAssetIds: [] };
    }
    const loaded = await loadProject(projectId);
    if (!loaded) {
      useProjectPersistence.setState({ routeMissingId: projectId });
      return { ok: false, notFound: true, missingAssetIds: [] };
    }
    const hydrated = await decodeLoadedProject(loaded);
    applyHydratedProject(hydrated);
    if (options.makeActive !== false) {
      await setActiveProjectId(projectId).catch(() => undefined);
    }
    await useLibrary.getState().refresh();
    if (options.navigate) {
      window.location.hash = hrefFor(`/sprites/${encodeURIComponent(projectId)}`);
    }
    return { ok: true, notFound: false, missingAssetIds: hydrated.missingAssetIds };
  } catch (error) {
    if (error instanceof StoreError && error.kind === 'unavailable') {
      useProjectPersistence.setState({ routeMissingId: projectId });
      return { ok: false, notFound: true, missingAssetIds: [] };
    }
    useProjectPersistence.setState({ error: messageOf(error) });
    return { ok: false, notFound: false, missingAssetIds: [] };
  } finally {
    useProjectPersistence.setState({ loading: false });
    useLibrary.setState({ busyProjectId: null });
  }
}

/** Restores the active saved project from IndexedDB on app start / reload, if one is stored. */
export async function restoreActiveSavedProject(): Promise<boolean> {
  const persistence = useProjectPersistence.getState();
  if (persistence.saving || persistence.loading) return false;

  useProjectPersistence.setState({ loading: true, error: null });
  try {
    if (!(await studioDatabaseExists())) return false;
    const loaded = await restoreActiveProject();
    if (!loaded) return false;
    const hydrated = await decodeLoadedProject(loaded);
    applyHydratedProject(hydrated);
    return true;
  } catch (error) {
    if (error instanceof StoreError && error.kind === 'unavailable') return false;
    useProjectPersistence.setState({ error: messageOf(error) });
    return false;
  } finally {
    useProjectPersistence.setState({ loading: false });
  }
}

/** Deletes exactly one saved project (and its assets). Resets the editor only if that deleted project was open. */
export async function deleteSavedProject(projectId: string): Promise<boolean> {
  if (useLibrary.getState().deletingProjectId !== null) return false;
  useLibrary.setState({ deletingProjectId: projectId, error: null });
  try {
    const result = await deleteProject(projectId);
    if (useSprite.getState().projectId === projectId) {
      useSprite.getState().reset();
      useAnchorFlow.getState().reset();
      useStripFlow.getState().reset();
      useEditorFlow.getState().reset();
      usePreviewFlow.getState().reset();
      useRepairFlow.getState().reset();
      useRepairHistory.getState().reset();
      useExportFlow.getState().reset();
      useProjectPersistence.setState({
        lastSavedAt: null,
        missingAssetIds: [],
        notice: null,
        noticeProjectId: null,
        error: null,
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
  useSprite.getState().reset();
  useAnchorFlow.getState().reset();
  useStripFlow.getState().reset();
  useEditorFlow.getState().reset();
  usePreviewFlow.getState().reset();
  useRepairFlow.getState().reset();
  useRepairHistory.getState().reset();
  useExportFlow.getState().reset();
  useProjectPersistence.setState({
    error: null,
    notice: null,
    noticeProjectId: null,
    lastSavedAt: null,
    missingAssetIds: [],
    routeMissingId: null,
  });
  if (await studioDatabaseExists()) {
    await setActiveProjectId(null).catch(() => undefined);
  }
  await useLibrary.getState().refresh();
  if (options.navigate) {
    window.location.hash = hrefFor('/sprites');
  }
}

/**
 * Runs once on app start before `window.__studio.ready` flips true: loads the Project Library index
 * and restores either the project named by `#/sprites/<id>` (if stored) or the active saved project.
 */
export function bootstrapStudioProjects(routeProjectId?: string): Promise<void> {
  if (useProjectPersistence.getState().bootstrapped) return Promise.resolve();
  if (bootstrapFlight) return bootstrapFlight;

  bootstrapFlight = (async () => {
    try {
      await useLibrary.getState().refresh();
      if (routeProjectId && routeProjectId !== useSprite.getState().projectId) {
        const result = await openSavedProject(routeProjectId, { makeActive: true });
        if (result.notFound) {
          await restoreActiveSavedProject();
          useProjectPersistence.setState({ routeMissingId: routeProjectId });
        }
      } else {
        await restoreActiveSavedProject();
      }
      await useLibrary.getState().refresh();
      await useLedgerStore.getState().refresh();
    } catch {
      // Unavailability or transient DB issues must never prevent the hub shell from becoming ready.
    } finally {
      useProjectPersistence.setState({ bootstrapped: true });
      bootstrapFlight = null;
    }
  })();

  return bootstrapFlight;
}
