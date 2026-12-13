import { registerAutomation, registerReader } from './automation';
import { currentRoute } from './router';
import { spriteProjectSnapshot } from './samples/sampleProjectStore';
import { samplesSnapshot } from './samples/samplesStore';
import { keySnapshot } from './state/keyStore';
import { getGeminiState } from '../shared/gemini';
import { listLedger } from '../shared/store';

/** The namespaces every hub page can rely on (architecture.md §13). Tool features add their own. */
export function registerShellAutomation(): void {
  registerAutomation('route', currentRoute);
  registerAutomation('key', keySnapshot);
  registerAutomation('gemini', getGeminiState);
  registerAutomation('samples', () => ({ ...samplesSnapshot(), spriteProject: spriteProjectSnapshot() }));
  registerReader('ledger', (projectId?: string) => listLedger(projectId === undefined ? {} : { projectId }));
}
