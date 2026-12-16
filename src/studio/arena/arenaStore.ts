import { create } from 'zustand';
import { loadSampleForTool } from '../library/projectLoader';
import type { ChosenSpriteProject } from '../library/types';
import { messageOf } from '../sprite/failure';
import type { ArenaEngine } from './ArenaEngine';
import { buildArenaCharacter, type ArenaCharacter } from './character';

export type ArenaStatus = 'idle' | 'loading' | 'ready' | 'error';

interface ArenaState {
  status: ArenaStatus;
  error: string | null;
  project: ChosenSpriteProject | null;
  character: ArenaCharacter | null;
  /** Loads the keyless sample character; a later choice supersedes a load still in flight. */
  loadSample: () => Promise<void>;
  choose: (project: ChosenSpriteProject) => void;
}

let loadSeq = 0;

export const useArena = create<ArenaState>((set) => ({
  status: 'idle',
  error: null,
  project: null,
  character: null,
  async loadSample() {
    const seq = ++loadSeq;
    set({ status: 'loading', error: null });
    try {
      const project = await loadSampleForTool();
      if (seq !== loadSeq) return;
      set({ status: 'ready', error: null, project, character: buildArenaCharacter(project) });
    } catch (error) {
      if (seq !== loadSeq) return;
      set({ status: 'error', error: messageOf(error) });
    }
  },
  choose(project) {
    loadSeq += 1;
    set({ status: 'ready', error: null, project, character: buildArenaCharacter(project) });
  },
}));

export function resetArena(): void {
  loadSeq += 1;
  activeEngine = null;
  useArena.setState({ status: 'idle', error: null, project: null, character: null });
}

let activeEngine: ArenaEngine | null = null;

export function setActiveArenaEngine(engine: ArenaEngine | null): void {
  activeEngine = engine;
}

type EngineSnapshot = ReturnType<ArenaEngine['snapshot']>;

/** What the live fields read while the arena page is not open. */
const CLOSED_ENGINE = {
  mode: null,
  clips: [],
  roles: null,
  selected: null,
  player: null,
  camera: null,
  world: null,
} as unknown as Partial<EngineSnapshot>;

/** `window.__studio.arena`: loading state, the chosen project and, while the page is open, the live simulation. */
export function arenaSnapshot() {
  const { status, error, project } = useArena.getState();
  return {
    status,
    error,
    project: project
      ? {
          source: project.source,
          id: project.id,
          name: project.name,
          clipCount: project.clips.length,
          frameCount: project.clips.reduce((total, clip) => total + clip.frames.length, 0),
        }
      : null,
    ...(activeEngine?.snapshot() ?? CLOSED_ENGINE),
  };
}
