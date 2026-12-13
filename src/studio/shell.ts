import { registerAutomation } from './automation';
import { currentRoute } from './router';
import { samplesSnapshot } from './samples/samplesStore';
import { keySnapshot } from './state/keyStore';
import { getGeminiState } from '../shared/gemini';

/** The namespaces every hub page can rely on (architecture.md §13). Tool features add their own. */
export function registerShellAutomation(): void {
  registerAutomation('route', currentRoute);
  registerAutomation('key', keySnapshot);
  registerAutomation('gemini', getGeminiState);
  registerAutomation('samples', samplesSnapshot);
}
