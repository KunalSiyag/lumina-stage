import { loadProject } from '../../shared/store';
import { useSampleProject } from '../samples/sampleProjectStore';
import { decodeLoadedProject, toChosenFromLoaded, toChosenFromSample } from './projectCodec';
import type { ChosenSpriteProject } from './types';

/** Loads the built-in keyless sample sprite project in the shared tool shape without mutating the memoized sample. */
export async function loadSampleForTool(): Promise<ChosenSpriteProject> {
  const sample = await useSampleProject.getState().ensure();
  return toChosenFromSample(sample);
}

/** Loads one saved project from IndexedDB in the shared tool shape without touching the Sprite Generator's editing state. */
export async function loadSavedForTool(projectId: string): Promise<ChosenSpriteProject> {
  const loaded = await loadProject(projectId);
  if (!loaded) throw new Error(`Saved project "${projectId}" could not be found in IndexedDB.`);
  const hydrated = await decodeLoadedProject(loaded);
  return toChosenFromLoaded(hydrated);
}
