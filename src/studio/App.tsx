import { useEffect, useRef } from 'react';
import { KeyPanel } from './components/KeyPanel';
import { Nav } from './components/Nav';
import { TopBar } from './components/TopBar';
import { markReady } from './automation';
import { headingFor, pageFor } from './pages';
import { useRoute } from './router';
import { useKeyStore } from './state/keyStore';

const KEY_PROBE_LIMIT_MS = 2000;

/** Ready means the first routed render is committed and the key source (dev proxy probe) is known. */
function useReadySignal(): void {
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, KEY_PROBE_LIMIT_MS);
    });
    void Promise.race([useKeyStore.getState().refresh().catch(() => undefined), limit]).then(() => {
      clearTimeout(timer);
      markReady();
    });
    return () => clearTimeout(timer);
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
