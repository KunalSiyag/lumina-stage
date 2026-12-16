import { create } from 'zustand';
import { rgbaHash } from '../../shared/image/hash';
import type { RgbaImage } from '../../shared/image/rgba';
import type { ChosenSpriteProject } from '../library/types';
import { sampleUrl } from '../samples/manifest';
import { SAMPLE_ANCHOR_ID, SAMPLE_PROJECT_NAME } from '../samples/sampleProject';
import { messageOf, type GenerationFailure } from '../sprite/failure';
import { listSavedTurnarounds, loadSavedTurnaround, type SavedTurnaroundItem } from './turnaroundLibrary';
import type { TurnaroundRequestSummary } from './turnaroundRequest';
import { turnaroundPipeline, useTurnaround } from './turnaroundStore';

/** The approved character image a turnaround is drawn from. */
export interface TurnaroundReference {
  source: 'sample' | 'saved';
  /** The saved project id, or the sample asset id for the bundled sample. */
  projectId: string;
  name: string;
  label: string;
  image: RgbaImage;
  hash: string;
}

export type TurnaroundGenerationStatus = 'idle' | 'running' | 'succeeded' | 'failed';

/** What Google sent back when it could not be made into a turnaround; kept so a paid image is never lost. */
export interface ReturnedImage {
  width: number;
  height: number;
  figures: number;
  mimeType: string;
  bytes: Uint8Array<ArrayBuffer>;
}

export interface TurnaroundGenerationResult {
  projectId: string;
  name: string;
  directions: string[];
  viewHashes: string[];
  cell: { w: number; h: number };
}

export interface TurnaroundGeneration {
  status: TurnaroundGenerationStatus;
  attempts: number;
  /** Project id of the current attempt; the ledger entry and a saved result share it. */
  projectId: string | null;
  request: TurnaroundRequestSummary | null;
  failure: GenerationFailure | null;
  result: TurnaroundGenerationResult | null;
  returned: ReturnedImage | null;
  startedAt: number | null;
  finishedAt: number | null;
}

export type LibraryStatus = 'idle' | 'loading' | 'ready' | 'error';

interface GenerationStoreState {
  reference: TurnaroundReference | null;
  referenceStatus: 'idle' | 'loading' | 'ready' | 'error';
  referenceNotice: string | null;
  prompt: string;
  generation: TurnaroundGeneration;
  library: { status: LibraryStatus; error: string | null; items: SavedTurnaroundItem[] };
  /** Saved turnaround being opened in the viewer. */
  opening: string | null;
  openError: string | null;
  chooseProject: (project: ChosenSpriteProject) => void;
  loadDefaultReference: () => Promise<void>;
  setPrompt: (prompt: string) => void;
  dismiss: () => void;
  refreshLibrary: () => Promise<void>;
  openSaved: (projectId: string) => Promise<void>;
  showSample: () => Promise<void>;
}

export function idleTurnaroundGeneration(): TurnaroundGeneration {
  return {
    status: 'idle',
    attempts: 0,
    projectId: null,
    request: null,
    failure: null,
    result: null,
    returned: null,
    startedAt: null,
    finishedAt: null,
  };
}

let referenceSeq = 0;
let openSeq = 0;
let libraryTask: Promise<void> | null = null;

function initialState() {
  return {
    reference: null as TurnaroundReference | null,
    referenceStatus: 'idle' as GenerationStoreState['referenceStatus'],
    referenceNotice: null as string | null,
    prompt: '',
    generation: idleTurnaroundGeneration(),
    library: { status: 'idle' as LibraryStatus, error: null as string | null, items: [] as SavedTurnaroundItem[] },
    opening: null as string | null,
    openError: null as string | null,
  };
}

export const useTurnaroundGeneration = create<GenerationStoreState>((set, get) => ({
  ...initialState(),

  chooseProject(project) {
    referenceSeq += 1;
    if (!project.anchor) {
      set({
        reference: null,
        referenceStatus: 'ready',
        referenceNotice: `"${project.name}" has no approved anchor, so it cannot be a turnaround reference. Choose another project.`,
      });
      return;
    }
    set({
      reference: {
        source: project.source,
        projectId: project.source === 'sample' ? SAMPLE_ANCHOR_ID : project.id,
        name: project.name,
        label: project.anchor.label,
        image: project.anchor.image,
        hash: project.anchor.hash,
      },
      referenceStatus: 'ready',
      referenceNotice: null,
    });
  },

  async loadDefaultReference() {
    if (get().reference || get().referenceStatus === 'loading') return;
    const seq = ++referenceSeq;
    set({ referenceStatus: 'loading' });
    try {
      const url = sampleUrl(`${SAMPLE_ANCHOR_ID}.png`);
      const response = await globalThis.fetch(url);
      if (!response.ok) throw new Error(`The sample file ${url} answered HTTP ${response.status}.`);
      const bytes = new Uint8Array(await response.arrayBuffer());
      const { image } = await turnaroundPipeline().call('decode', { bytes }, [bytes.buffer]);
      const hash = await rgbaHash(image);
      if (seq !== referenceSeq || get().reference) return;
      set({
        reference: { source: 'sample', projectId: SAMPLE_ANCHOR_ID, name: SAMPLE_PROJECT_NAME, label: SAMPLE_ANCHOR_ID, image, hash },
        referenceStatus: 'ready',
        referenceNotice: null,
      });
    } catch (error) {
      if (seq !== referenceSeq) return;
      set({ referenceStatus: 'error', referenceNotice: `The sample reference could not be loaded: ${messageOf(error)}` });
    }
  },

  setPrompt(prompt) {
    set({ prompt });
  },

  dismiss() {
    const { generation } = get();
    if (generation.status === 'running') return;
    set({ generation: { ...generation, status: 'idle', failure: null, returned: null } });
  },

  refreshLibrary() {
    set((state) => ({ library: { ...state.library, status: state.library.status === 'ready' ? 'ready' : 'loading', error: null } }));
    const read = async () => {
      try {
        const items = await listSavedTurnarounds();
        set({ library: { status: 'ready', error: null, items } });
      } catch (error) {
        set((state) => ({ library: { ...state.library, status: 'error', error: messageOf(error) } }));
      }
    };
    // Reads run one after another, so a refresh asked for after a save never ends with an older, pre-save list.
    const task = (libraryTask ?? Promise.resolve()).then(read);
    libraryTask = task;
    void task.finally(() => {
      if (libraryTask === task) libraryTask = null;
    });
    return task;
  },

  async openSaved(projectId) {
    const seq = ++openSeq;
    set({ opening: projectId, openError: null });
    try {
      const turnaround = await loadSavedTurnaround(projectId, turnaroundPipeline());
      if (seq !== openSeq) return;
      useTurnaround.getState().showSet(turnaround);
      set({ opening: null });
    } catch (error) {
      if (seq !== openSeq) return;
      set({ opening: null, openError: messageOf(error) });
    }
  },

  async showSample() {
    openSeq += 1;
    set({ opening: null, openError: null });
    await useTurnaround.getState().loadSample();
  },
}));

export function resetTurnaroundGeneration(): void {
  referenceSeq += 1;
  openSeq += 1;
  libraryTask = null;
  useTurnaroundGeneration.setState(initialState());
}

/** Generation, reference and saved-turnaround fields of `window.__studio.turnaround`. No pixels, no key. */
export function turnaroundGenerationSnapshot() {
  const state = useTurnaroundGeneration.getState();
  const { reference, generation, library } = state;
  return {
    reference: reference
      ? {
          source: reference.source,
          projectId: reference.projectId,
          name: reference.name,
          label: reference.label,
          width: reference.image.width,
          height: reference.image.height,
          hash: reference.hash,
        }
      : null,
    referenceStatus: state.referenceStatus,
    referenceNotice: state.referenceNotice,
    generation: {
      status: generation.status,
      attempts: generation.attempts,
      projectId: generation.projectId,
      request: generation.request,
      failure: generation.failure,
      result: generation.result,
      returned: generation.returned
        ? {
            width: generation.returned.width,
            height: generation.returned.height,
            figures: generation.returned.figures,
            mimeType: generation.returned.mimeType,
            byteLength: generation.returned.bytes.byteLength,
          }
        : null,
      startedAt: generation.startedAt,
      finishedAt: generation.finishedAt,
    },
    library: {
      status: library.status,
      error: library.error,
      count: library.items.length,
      items: library.items.map((item) => ({
        id: item.id,
        name: item.name,
        referenceName: item.referenceName,
        createdAt: item.createdAt,
        updatedAt: item.updatedAt,
      })),
      opening: state.opening,
      openError: state.openError,
    },
  };
}
