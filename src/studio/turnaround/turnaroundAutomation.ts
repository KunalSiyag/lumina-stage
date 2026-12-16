import { turnaroundGenerationSnapshot } from './generationStore';
import { turnaroundSnapshot } from './turnaroundStore';

/** `window.__studio.turnaround`: the viewer state plus the reference, the generation and the saved turnarounds. */
export function turnaroundAutomationSnapshot() {
  return { ...turnaroundSnapshot(), ...turnaroundGenerationSnapshot() };
}
