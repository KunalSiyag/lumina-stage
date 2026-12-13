import { hrefFor } from '../router';
import { useKeyStore } from '../state/keyStore';
import { useUi } from '../state/ui';

export function TopBar() {
  const present = useKeyStore((state) => state.present);
  const devProxy = useKeyStore((state) => state.devProxy);
  const openKeyPanel = useUi((state) => state.openKeyPanel);
  const keyLabel = present ? 'saved' : devProxy ? 'dev server' : 'not set';

  return (
    <header className="st-topbar">
      <a className="st-brand" href={hrefFor('/')} data-testid="brand">
        <svg className="st-brand-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
          <circle cx="12" cy="12" r="9.5" />
          <path d="M12 2.5 L15.5 9.5 M20.2 7.2 L12.8 10.5 M20.2 16.8 L13.8 13.2 M12 21.5 L8.5 14.5 M3.8 16.8 L11.2 13.5 M3.8 7.2 L10.2 10.8" />
        </svg>
        <span className="st-brand-name">
          Sprite <span>Studio</span>
        </span>
      </a>
      <div className="st-spacer" />
      <a className="st-btn" href="stage.html" data-testid="link-cinema-stage">
        Cinema Stage <span aria-hidden="true">↗</span>
      </a>
      <button
        type="button"
        className="st-btn"
        data-testid="key-button"
        aria-haspopup="dialog"
        onClick={openKeyPanel}
      >
        <span className="st-dot" data-on={present || devProxy ? 'true' : 'false'} aria-hidden="true" />
        API key
        <span className="st-mono st-key-state" data-testid="key-button-state">
          {keyLabel}
        </span>
      </button>
    </header>
  );
}
