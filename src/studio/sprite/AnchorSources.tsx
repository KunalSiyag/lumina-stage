import { useState, useSyncExternalStore, type DragEvent } from 'react';
import { estimateCostUsd, formatUsd, getGeminiState, subscribeGemini } from '../../shared/gemini';
import { hrefFor } from '../router';
import { useKeyStore } from '../state/keyStore';
import { useUi } from '../state/ui';
import { generateAnchor, importAnchorFile, loadFullSample, loadSampleAnchor } from './anchorActions';
import { useAnchorFlow } from './anchorFlow';
import { useSprite } from './spriteStore';

function Busy({ children }: { children: string }) {
  return (
    <div className="st-progress" role="status" data-testid="anchor-busy">
      <span className="st-spinner" aria-hidden="true" />
      {children}
    </div>
  );
}

function SampleSource({ disabled }: { disabled: boolean }) {
  const busy = useAnchorFlow((state) => state.busy);
  return (
    <section className="st-panel st-source" aria-labelledby="anchor-src-sample" data-testid="anchor-source-sample">
      <div className="st-sec-head" id="anchor-src-sample">
        <span>SAMPLE</span>
        <span className="st-hint">No key needed</span>
      </div>
      <p className="st-text">Fox Mechanic is original art that ships with the studio. Nothing is sent to Google.</p>
      <div className="st-row">
        <button type="button" className="st-btn-accent" data-testid="anchor-sample" disabled={disabled} onClick={() => void loadSampleAnchor()}>
          Use the sample anchor
        </button>
        <button type="button" className="st-btn" data-testid="anchor-sample-project" disabled={disabled} onClick={() => void loadFullSample()}>
          Load the full sample project
        </button>
      </div>
      <p className="st-fine">
        The full sample project adds the idle, walk and jump clips, already sliced and aligned. It replaces the project in progress.
      </p>
      {busy === 'sample' && <Busy>Reading the sample anchor…</Busy>}
      {busy === 'sample-project' && <Busy>Slicing and aligning the sample strips…</Busy>}
    </section>
  );
}

function UploadSource({ disabled }: { disabled: boolean }) {
  const busy = useAnchorFlow((state) => state.busy);
  const [dragging, setDragging] = useState(false);

  function take(files: FileList | null) {
    const file = files?.item(0);
    if (file) void importAnchorFile(file);
  }

  function onDrop(event: DragEvent) {
    event.preventDefault();
    setDragging(false);
    if (!disabled) take(event.dataTransfer.files);
  }

  return (
    <section
      className={`st-panel st-source st-dropzone${dragging ? ' dragging' : ''}`}
      aria-labelledby="anchor-src-upload"
      data-testid="anchor-source-upload"
      onDragOver={(event) => {
        event.preventDefault();
        if (!disabled) setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={onDrop}
    >
      <div className="st-sec-head" id="anchor-src-upload">
        <span>UPLOAD</span>
        <span className="st-hint">Stays in this browser</span>
      </div>
      <p className="st-text">A full-body character on a transparent background, as a PNG. Drop it here or choose a file.</p>
      <label className="st-label" htmlFor="st-anchor-file">
        <span>Character image</span>
      </label>
      <input
        id="st-anchor-file"
        className="st-file"
        type="file"
        accept="image/png,image/jpeg,image/webp"
        disabled={disabled}
        data-testid="anchor-upload"
        onChange={(event) => {
          take(event.target.files);
          event.target.value = '';
        }}
      />
      {busy === 'upload' && <Busy>Reading the image…</Busy>}
    </section>
  );
}

function GenerateSource({ disabled }: { disabled: boolean }) {
  const prompt = useAnchorFlow((state) => state.prompt);
  const setPrompt = useAnchorFlow((state) => state.setPrompt);
  const promptNotice = useAnchorFlow((state) => state.promptNotice);
  const generation = useAnchorFlow((state) => state.generation);
  const dismissFailure = useAnchorFlow((state) => state.dismissFailure);
  const gemini = useSyncExternalStore(subscribeGemini, getGeminiState);
  const keyPresent = useKeyStore((state) => state.present);
  const devProxy = useKeyStore((state) => state.devProxy);
  const openKeyPanel = useUi((state) => state.openKeyPanel);
  const hasApproved = useSprite((state) => state.anchor !== null);

  const running = generation.status === 'running';
  const reachedGoogle = generation.log.some((attempt) => attempt.reachedNetwork);
  const otherCall = gemini.inFlight && !running;
  const locked = disabled || running || otherCall;
  const cost = formatUsd(estimateCostUsd({ imageSize: '1K', referenceCount: 0 }));
  const failure = generation.failure;
  const keyText = keyPresent ? 'A key is saved in this browser.' : devProxy ? 'The local dev server holds a key.' : 'No key is saved in this browser.';

  return (
    <section className="st-panel st-source" aria-labelledby="anchor-src-describe" data-testid="anchor-source-generate">
      <div className="st-sec-head" id="anchor-src-describe">
        <span>DESCRIBE</span>
        <span className="st-hint">Sends a real, priced request</span>
      </div>
      <label className="st-label" htmlFor="st-anchor-prompt">
        <span>Character prompt</span>
      </label>
      <textarea
        id="st-anchor-prompt"
        className="st-input"
        rows={3}
        value={prompt}
        data-testid="anchor-prompt"
        onChange={(event) => setPrompt(event.target.value)}
      />
      {promptNotice && (
        <p className="st-notice" role="status" data-testid="anchor-prompt-notice">
          {promptNotice}
        </p>
      )}
      <p className="st-cost" data-testid="anchor-cost">
        One 1K transparent image costs about <strong>{cost}</strong> on a paid key. Nothing is sent until you press a button, and the app never retries.
      </p>
      <div className="st-row">
        <button type="button" className="st-btn-accent" data-testid="anchor-generate" disabled={locked} onClick={() => void generateAnchor(prompt)}>
          {running ? 'Waiting for Google…' : `Generate anchor · about ${cost}`}
        </button>
        {reachedGoogle && (
          <button type="button" className="st-btn" data-testid="anchor-regenerate" disabled={locked} onClick={() => void generateAnchor(prompt)}>
            Regenerate · about {cost}
          </button>
        )}
        <button type="button" className="st-btn" data-testid="anchor-open-key" onClick={openKeyPanel}>
          Key panel
        </button>
      </div>
      <p className="st-fine" data-testid="anchor-key-status">
        {keyText}
      </p>
      {otherCall && <p className="st-fine">Another generation is running. Wait for it to finish.</p>}

      <div aria-live="polite" data-testid="anchor-generation" data-status={generation.status} data-attempts={generation.attempts}>
        {running && (
          <div className="st-progress" data-testid="anchor-generating">
            <span className="st-spinner" aria-hidden="true" />
            Request sent. Google can take up to 300 seconds; it stops after that.
          </div>
        )}
        {failure && (
          <div className="st-banner error" role="alert" data-testid="anchor-error" data-kind={failure.kind}>
            <p data-testid="anchor-error-message">{failure.message}</p>
            {failure.kind !== 'missing_key' && failure.kind !== 'busy' && (
              <p className="st-mono st-fine" data-testid="anchor-error-meta">
                Gemini
                {failure.status !== null ? ` · HTTP ${failure.status}` : ''}
                {failure.code ? ` · ${failure.code}` : ''}
              </p>
            )}
            {failure.upstreamMessage && (
              <p className="st-fine" data-testid="anchor-error-upstream">
                Google said: {failure.upstreamMessage}
              </p>
            )}
            {hasApproved && <p data-testid="anchor-error-kept">Your approved anchor was not changed.</p>}
            <div className="st-row">
              {(failure.kind === 'missing_key' || failure.kind === 'auth') && (
                <button type="button" className="st-btn" data-testid="anchor-error-key" onClick={openKeyPanel}>
                  Open the key panel
                </button>
              )}
              {(failure.kind === 'missing_key' || failure.kind === 'quota' || failure.kind === 'auth') && (
                <button
                  type="button"
                  className="st-btn"
                  data-testid="anchor-error-sample"
                  disabled={disabled}
                  onClick={() => {
                    dismissFailure();
                    void loadSampleAnchor();
                  }}
                >
                  Use the sample anchor instead
                </button>
              )}
              {failure.kind === 'missing_key' && (
                <a className="st-btn" href={hrefFor('/samples')} data-testid="anchor-error-library">
                  Browse the sample library
                </a>
              )}
              <button type="button" className="st-btn" data-testid="anchor-error-dismiss" onClick={dismissFailure}>
                Dismiss
              </button>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

export function AnchorSources() {
  const busy = useAnchorFlow((state) => state.busy);
  const importError = useAnchorFlow((state) => state.importError);
  const dismiss = useAnchorFlow((state) => state.dismissImportError);
  const generating = useAnchorFlow((state) => state.generation.status === 'running');
  const disabled = busy !== null || generating;

  return (
    <div className="st-anchor-sources">
      {importError && (
        <div className="st-banner error" role="alert" data-testid="anchor-import-error">
          <p>{importError}</p>
          <div className="st-row">
            <button type="button" className="st-btn" data-testid="anchor-import-error-dismiss" onClick={dismiss}>
              Dismiss
            </button>
          </div>
        </div>
      )}
      <SampleSource disabled={disabled} />
      <UploadSource disabled={disabled} />
      <GenerateSource disabled={disabled} />
    </div>
  );
}
