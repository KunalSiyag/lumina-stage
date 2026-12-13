/**
 * Read-only automation surface (`window.__studio`, architecture.md §13).
 * Features register a getter per namespace; each read returns a fresh JSON snapshot, so a
 * validator can never mutate app state through it. Nothing registered here may carry the API key.
 */

export type AutomationGetter = () => unknown;
export type AutomationReader = (...args: never[]) => Promise<unknown>;

type StudioRoot = Record<string, unknown> & { read: Record<string, AutomationReader> };

const getters = new Map<string, AutomationGetter>();
let ready = false;

function snapshot(value: unknown): unknown {
  return value === undefined ? null : JSON.parse(JSON.stringify(value));
}

function defineGetter(root: object, name: string, getter: AutomationGetter): void {
  Object.defineProperty(root, name, {
    get: () => snapshot(getter()),
    enumerable: true,
    configurable: true,
  });
}

function studioRoot(): StudioRoot {
  const host = window as unknown as { __studio?: StudioRoot };
  if (host.__studio) return host.__studio;
  const root = {} as StudioRoot;
  Object.defineProperty(root, 'read', { value: {}, enumerable: true });
  defineGetter(root, 'ready', () => ready);
  Object.defineProperty(window, '__studio', { value: root, configurable: true });
  registerReader('canvasHash', canvasHash);
  return root;
}

/** Exposes `window.__studio[name]` as a getter that returns a fresh snapshot. Returns an unregister function. */
export function registerAutomation(name: string, getter: AutomationGetter): () => void {
  if (name === 'read' || name === 'ready') throw new Error(`"${name}" is reserved by the automation registry.`);
  const root = studioRoot();
  getters.set(name, getter);
  defineGetter(root, name, getter);
  return () => {
    if (getters.get(name) !== getter) return;
    getters.delete(name);
    delete root[name];
  };
}

/** Async read helper under `window.__studio.read.<name>`; it may only read. */
export function registerReader(name: string, reader: AutomationReader): () => void {
  const root = studioRoot();
  root.read[name] = reader;
  return () => {
    if (root.read[name] === reader) delete root.read[name];
  };
}

/** True after the first routed render; set once and never cleared. */
export function markReady(): void {
  studioRoot();
  ready = true;
}

function hex(bytes: ArrayBuffer): string {
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** SHA-256 of a canvas's PNG data URL: the same digest the validation recipes compute by hand. */
export async function canvasHash(testId: string): Promise<{ w: number; h: number; sha256: string }> {
  const element = [...document.querySelectorAll('[data-testid]')].find(
    (candidate) => candidate.getAttribute('data-testid') === testId,
  );
  if (!(element instanceof HTMLCanvasElement)) throw new Error(`No canvas has data-testid "${testId}".`);
  const encoded = new TextEncoder().encode(element.toDataURL('image/png'));
  const digest = await crypto.subtle.digest('SHA-256', encoded);
  return { w: element.width, h: element.height, sha256: hex(digest) };
}

/** Test helper: removes the global and forgets every registration. */
export function resetAutomation(): void {
  getters.clear();
  ready = false;
  delete (window as unknown as { __studio?: unknown }).__studio;
}
