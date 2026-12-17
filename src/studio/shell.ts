import { registerAutomation, registerReader } from './automation';
import { librarySnapshot } from './library/libraryStore';
import { readActiveProjectId, readAssetHashes, readProjects } from './library/readers';
import { renderedRoute } from './router';
import { spriteProjectSnapshot } from './samples/sampleProjectStore';
import { samplesSnapshot } from './samples/samplesStore';
import { keySnapshot } from './state/keyStore';
import { pixelSnapshot } from './sprite/pixelSnapshot';
import { projectSnapshot, spriteSnapshot } from './sprite/snapshots';
import { getGeminiState } from '../shared/gemini';
import { listLedger } from '../shared/store';

/** The namespaces every hub page can rely on (architecture.md §13). Tool features add their own. */
export function registerShellAutomation(): void {
  registerAutomation('route', renderedRoute);
  registerAutomation('key', keySnapshot);
  registerAutomation('gemini', getGeminiState);
  registerAutomation('samples', () => ({ ...samplesSnapshot(), spriteProject: spriteProjectSnapshot() }));
  registerAutomation('library', librarySnapshot);
  registerAutomation('project', projectSnapshot);
  registerAutomation('sprite', spriteSnapshot);
  registerAutomation('pixel', pixelSnapshot);
  registerReader('ledger', (projectId?: string) => listLedger(projectId === undefined ? {} : { projectId }));
  registerReader('projects', readProjects);
  registerReader('assetHashes', (projectId: string) => readAssetHashes(projectId));
  registerReader('activeProjectId', readActiveProjectId);
}
