import { create } from 'zustand';
import { StoreError, getActiveProjectId, listProjects, type ProjectListItem } from '../../shared/store';
import { studioDatabaseExists } from './dbProbe';

export type LibraryStatus = 'idle' | 'loading' | 'ready' | 'error';

interface LibraryState {
  status: LibraryStatus;
  error: string | null;
  items: ProjectListItem[];
  activeProjectId: string | null;
  busyProjectId: string | null;
  deletingProjectId: string | null;
  thumbDims: Record<string, { w: number; h: number }>;
  refresh: () => Promise<ProjectListItem[]>;
  setThumbDims: (projectId: string, w: number, h: number) => void;
  reset: () => void;
}

function initialState() {
  return {
    status: 'idle' as LibraryStatus,
    error: null as string | null,
    items: [] as ProjectListItem[],
    activeProjectId: null as string | null,
    busyProjectId: null as string | null,
    deletingProjectId: null as string | null,
    thumbDims: {} as Record<string, { w: number; h: number }>,
  };
}

let inFlight: Promise<ProjectListItem[]> | null = null;

/** Saved project metadata list from IndexedDB; shared by Project Library and ProjectChooser. */
export const useLibrary = create<LibraryState>((set, get) => ({
  ...initialState(),
  async refresh() {
    if (inFlight) return inFlight;
    if (get().status === 'idle') set({ status: 'loading', error: null });
    inFlight = (async () => {
      try {
        if (!(await studioDatabaseExists())) {
          set({ status: 'ready', error: null, items: [], activeProjectId: null, thumbDims: {} });
          return [];
        }
        const [items, activeProjectId] = await Promise.all([listProjects(), getActiveProjectId()]);
        const keptDims: Record<string, { w: number; h: number }> = {};
        const prev = get().thumbDims;
        for (const item of items) {
          if (prev[item.id]) keptDims[item.id] = prev[item.id]!;
        }
        set({ status: 'ready', error: null, items, activeProjectId, thumbDims: keptDims });
        return items;
      } catch (error) {
        if (error instanceof StoreError && error.kind === 'unavailable') {
          set({ status: 'ready', error: null, items: [], activeProjectId: null, thumbDims: {} });
          return [];
        }
        const message = error instanceof Error ? error.message : String(error);
        set({ status: 'error', error: message });
        return get().items;
      } finally {
        inFlight = null;
      }
    })();
    return inFlight;
  },
  setThumbDims(projectId, w, h) {
    if (w <= 0 || h <= 0) return;
    const prev = get().thumbDims[projectId];
    if (prev && prev.w === w && prev.h === h) return;
    set((state) => ({ thumbDims: { ...state.thumbDims, [projectId]: { w, h } } }));
  },
  reset() {
    inFlight = null;
    set(initialState());
  },
}));

/** `window.__studio.library` (architecture.md §13): JSON-only summary of saved projects in this browser. */
export function librarySnapshot() {
  const { status, error, items, activeProjectId, busyProjectId, deletingProjectId, thumbDims } = useLibrary.getState();
  return {
    status,
    error,
    activeProjectId,
    busyProjectId,
    deletingProjectId,
    count: items.length,
    projects: items.map((item) => ({
      id: item.id,
      name: item.name,
      kind: item.kind,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
      clipCount: item.clipCount,
      frameCount: item.frameCount,
      thumbnailBytes: item.thumbnail.size,
      thumbnailType: item.thumbnail.type || 'image/png',
      thumbnailWidth: thumbDims[item.id]?.w ?? null,
      thumbnailHeight: thumbDims[item.id]?.h ?? null,
      active: item.id === activeProjectId,
    })),
  };
}
