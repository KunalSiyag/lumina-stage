import { useEffect, useRef } from 'react';
import { KeyPanel } from './components/KeyPanel';
import { Nav } from './components/Nav';
import { TopBar } from './components/TopBar';
import { markReady } from './automation';
import { bootstrapStudioProjects } from './library/projectActions';
import { headingFor, pageFor } from './pages';
import { currentRoute, setRenderedRoute, useRoute } from './router';
import { useKeyStore } from './state/keyStore';

const KEY_PROBE_LIMIT_MS = 2000;
const RESTORE_LIMIT_MS = 10000;

/** Ready means the first routed render is committed, the key source is known, and any active saved project is restored. */
function useReadySignal(): void {
  useEffect(() => {
    let keyTimer: ReturnType<typeof setTimeout> | undefined;
    let restoreTimer: ReturnType<typeof setTimeout> | undefined;

    const keyLimit = new Promise<void>((resolve) => {
      keyTimer = setTimeout(resolve, KEY_PROBE_LIMIT_MS);
    });
    const restoreLimit = new Promise<void>((resolve) => {
      restoreTimer = setTimeout(resolve, RESTORE_LIMIT_MS);
    });

    const initial = currentRoute();
    const routeProjectId = initial.name === 'sprites' ? initial.params.projectId : undefined;

    void Promise.all([
      Promise.race([useKeyStore.getState().refresh().catch(() => undefined), keyLimit]),
      Promise.race([bootstrapStudioProjects(routeProjectId).catch(() => undefined), restoreLimit]),
    ]).then(() => {
      clearTimeout(keyTimer);
      clearTimeout(restoreTimer);
      markReady();
    });

    return () => {
      clearTimeout(keyTimer);
      clearTimeout(restoreTimer);
    };
  }, []);
}

export function App() {
  const route = useRoute();
  const mainRef = useRef<HTMLElement>(null);
  const heading = headingFor(route);

  useReadySignal();

  useEffect(() => {
    document.title = route.name === 'home' ? 'Sprite Studio' : `${heading} · Sprite Studio`;
  }, [route.name, heading]);

  // Publishes the route only once its page is on screen, so `window.__studio.route` can never
  // report a destination whose heading has not rendered (the raw hash flips a frame earlier).
  useEffect(() => {
    setRenderedRoute(route);
  }, [route]);

  return (
    <div className="st-app">
      <button type="button" className="st-skip" onClick={() => mainRef.current?.focus()}>
        Skip to content
      </button>
      <TopBar />
      <div className="st-shell">
        <Nav />
        <main className="st-main" id="st-main" ref={mainRef} tabIndex={-1} data-testid="main" data-route={route.name}>
          {pageFor(route)}
        </main>
      </div>
      <KeyPanel />
    </div>
  );
}
