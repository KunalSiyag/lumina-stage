import { useState, useSyncExternalStore, type FormEvent } from 'react';
import {
  formatUsd,
  getGeminiState,
  readByokKey,
  subscribeGemini,
} from '../../shared/gemini';
import { hrefFor } from '../router';
import { useKeyStore } from '../state/keyStore';
import { DEFAULT_TEST_PROMPT, testGenerationCostUsd, useTestGeneration } from '../state/testGeneration';
import { useUi } from '../state/ui';
import { Modal } from './Modal';

type Notice = { tone: 'ok' | 'info'; text: string } | null;

const TITLE_ID = 'st-key-title';

function KeyPanelBody() {
  const closeKeyPanel = useUi((state) => state.closeKeyPanel);
  const present = useKeyStore((state) => state.present);
  const devProxy = useKeyStore((state) => state.devProxy);
  const saveKey = useKeyStore((state) => state.save);
  const clearKey = useKeyStore((state) => state.clear);
  const gemini = useSyncExternalStore(subscribeGemini, getGeminiState);

  // Initialised once when the panel opens, so the key is never held in module state.
  const [draft, setDraft] = useState(() => readByokKey() ?? '');
  const [notice, setNotice] = useState<Notice>(null);
  const [prompt, setPrompt] = useState(DEFAULT_TEST_PROMPT);

  const test = useTestGeneration();
  const cost = formatUsd(testGenerationCostUsd());
  const running = gemini.inFlight || test.status === 'running';

  const status = present
    ? 'A key is saved in this browser.'
    : devProxy
      ? 'No key is saved. The local dev server holds one and will be used.'
      : 'No key is saved. Generation is off; the sample library works without one.';

  function onSave(event: FormEvent) {
    event.preventDefault();
    if (draft.trim() === '') {
      setNotice({ tone: 'info', text: 'Paste a key first.' });
      return;
    }
    saveKey(draft);
    test.reset();
    setNotice({ tone: 'ok', text: 'Key saved in this browser.' });
  }

  function onClear() {
    clearKey();
    test.reset();
    setDraft('');
    setNotice({ tone: 'info', text: 'Key cleared. Nothing is stored any more.' });
  }

  return (
    <>
      <div className="st-modal-head">
        <div>
          <h2 id={TITLE_ID}>Gemini API key</h2>
          <p className="st-modal-sub">
            Bring your own key for Nano Banana 3. It stays in this browser&apos;s localStorage and is sent only to{' '}
            <code>generativelanguage.googleapis.com</code>.
          </p>
        </div>
        <button type="button" className="st-modal-close" aria-label="Close key panel" data-testid="key-panel-close" onClick={closeKeyPanel}>
          ×
        </button>
      </div>

      <div className="st-modal-body">
        <form onSubmit={onSave} data-testid="key-form">
          <label className="st-label" htmlFor="st-key-input">
            <span>API key</span>
            <span className="st-hint">Masked. Never saved in projects.</span>
          </label>
          <input
            id="st-key-input"
            className="st-input"
            type="password"
            name="gemini-key"
            autoComplete="off"
            spellCheck={false}
            autoCapitalize="off"
            placeholder="AIza…"
            data-testid="key-input"
            data-autofocus
            data-1p-ignore
            data-lpignore="true"
            value={draft}
            onChange={(event) => {
              setDraft(event.target.value);
              setNotice(null);
            }}
          />
          <div className="st-row">
            <button type="submit" className="st-btn-accent" data-testid="key-save">
              Save key
            </button>
            <button type="button" className="st-btn" data-testid="key-clear" onClick={onClear}>
              Clear key
            </button>
          </div>
          <p className="st-key-status" role="status" data-testid="key-status" data-present={present ? 'true' : 'false'}>
            {status}
          </p>
          {notice && (
            <p className={`st-notice ${notice.tone}`} role="status" data-testid="key-notice">
              {notice.text}
            </p>
          )}
        </form>

        <div className="st-divider" />

        <section aria-labelledby="st-gen-title">
          <div className="st-sec-head" id="st-gen-title">
            <span>TEST GENERATION</span>
            <span className="st-hint">Sends a real, priced request</span>
          </div>
          <label className="st-label" htmlFor="st-gen-prompt">
            <span>Character prompt</span>
          </label>
          <textarea
            id="st-gen-prompt"
            className="st-input"
            rows={2}
            data-testid="gen-prompt"
            value={prompt}
            onChange={(event) => setPrompt(event.target.value)}
          />
          <p className="st-cost" data-testid="gen-cost">
            One 1K transparent image costs about <strong>{cost}</strong> on a paid key. Nothing is sent until you press
            the button, and the app never retries.
          </p>
          <div className="st-row">
            <button
              type="button"
              className="st-btn-accent lg"
              data-testid="gen-run"
              disabled={running || prompt.trim() === ''}
              onClick={() => void test.run(prompt)}
            >
              {running ? 'Waiting for Google…' : `Generate 1 image · about ${cost}`}
            </button>
          </div>

          <div className="st-gen-result" data-testid="gen-status" data-status={test.status} aria-live="polite">
            {test.status === 'running' && (
              <div className="st-progress">
                <span className="st-spinner" aria-hidden="true" />
                Request sent. Google can take up to 300 seconds; it stops after that.
              </div>
            )}
            {test.status === 'error' && test.failure && (
              <div className="st-banner error" role="alert" data-testid="gen-error" data-kind={test.failure.kind}>
                <p>{test.failure.message}</p>
                <p className="st-mono st-fine">
                  {test.failure.kind}
                  {test.failure.status !== null ? ` · HTTP ${test.failure.status}` : ''}
                  {test.failure.code && test.failure.code !== test.failure.kind ? ` · ${test.failure.code}` : ''}
                </p>
                {test.failure.kind === 'missing_key' && (
                  <p>
                    <a href={hrefFor('/samples')} onClick={closeKeyPanel} data-testid="gen-error-samples">
                      Open the sample library
                    </a>
                  </p>
                )}
              </div>
            )}
            {test.status === 'done' && test.image && (
              <figure className="st-gen-figure st-checker">
                <img src={test.image} alt="Generated character" data-testid="gen-result-image" />
                <figcaption className="st-mono st-fine">
                  Generated by Nano Banana 3 · charged about {formatUsd(test.chargedUsd ?? 0)}
                </figcaption>
              </figure>
            )}
          </div>
        </section>
      </div>

      <div className="st-modal-foot">
        <button type="button" className="st-btn" onClick={closeKeyPanel}>
          Done
        </button>
      </div>
    </>
  );
}

export function KeyPanel() {
  const open = useUi((state) => state.keyPanelOpen);
  const close = useUi((state) => state.closeKeyPanel);
  if (!open) return null;
  return (
    <Modal titleId={TITLE_ID} testId="key-panel" onClose={close}>
      <KeyPanelBody />
    </Modal>
  );
}
