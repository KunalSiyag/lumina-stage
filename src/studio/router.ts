import { useMemo, useSyncExternalStore } from 'react';
import { toolBySlug, type ToolSlug } from './tools';

export type RouteName = ToolSlug | 'home' | 'not-found';

export interface RouteInfo {
  path: string;
  name: RouteName;
  params: Record<string, string>;
}

function safeDecode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/** Parses `location.hash`. The document path never changes; only the hash does. */
export function parseRoute(hash: string): RouteInfo {
  const withoutHash = hash.startsWith('#') ? hash.slice(1) : hash;
  const pathPart = withoutHash.split('?')[0] ?? '';
  const segments = pathPart.split('/').filter(Boolean).map(safeDecode);
  const path = `/${segments.join('/')}`;
  const [first, second, ...rest] = segments;

  if (first === undefined) return { path: '/', name: 'home', params: {} };
  const tool = toolBySlug(first);
  if (!tool || rest.length > 0) return { path, name: 'not-found', params: {} };
  if (second === undefined) return { path, name: tool.slug, params: {} };
  if (tool.slug === 'sprites') return { path, name: 'sprites', params: { projectId: second } };
  return { path, name: 'not-found', params: {} };
}

export function hrefFor(path: string): string {
  return `#${path}`;
}

export function currentRoute(): RouteInfo {
  return parseRoute(window.location.hash);
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener('hashchange', onChange);
  return () => window.removeEventListener('hashchange', onChange);
}

function readHash(): string {
  return window.location.hash;
}

export function useRoute(): RouteInfo {
  const hash = useSyncExternalStore(subscribe, readHash, () => '');
  return useMemo(() => parseRoute(hash), [hash]);
}

let rendered: RouteInfo | null = null;

/**
 * The route whose page React has actually rendered, for `window.__studio.route`. The raw hash
 * flips the instant navigation happens, but the new page commits a frame later; reporting the
 * hash would let a wait observe a destination before its heading exists. Null until App commits
 * the first route, where the getter falls back to the live hash.
 */
export function renderedRoute(): RouteInfo {
  return rendered ?? parseRoute(window.location.hash);
}

/** Called by App after each committed routed render. */
export function setRenderedRoute(route: RouteInfo): void {
  rendered = route;
}

/** Test seam: forget the committed route so the next read falls back to the live hash. */
export function resetRenderedRoute(): void {
  rendered = null;
}
