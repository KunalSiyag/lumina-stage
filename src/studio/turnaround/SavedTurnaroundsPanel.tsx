import { useEffect } from 'react';
import { BlobImage } from '../components/BlobImage';
import { useTurnaroundGeneration } from './generationStore';
import { useTurnaround } from './turnaroundStore';

/** Which eight views the viewer shows: the bundled sample or a saved, generated turnaround. */
export function SavedTurnaroundsPanel() {
  const library = useTurnaroundGeneration((state) => state.library);
  const opening = useTurnaroundGeneration((state) => state.opening);
  const openError = useTurnaroundGeneration((state) => state.openError);
  const source = useTurnaround((state) => state.turnaround?.source ?? null);
  const status = useTurnaround((state) => state.status);

  useEffect(() => {
    void useTurnaroundGeneration.getState().refreshLibrary();
  }, []);

  const showingSample = source?.kind === 'sample';
  const shownId = source?.kind === 'generated' ? source.projectId : null;

  return (
    <section className="st-panel st-pad" aria-label="Saved turnarounds" data-testid="turnaround-library" data-count={library.items.length} data-status={library.status}>
      <div className="st-sec-head">
        <span>VIEWS FROM</span>
        <span className="st-hint">{library.items.length} saved</span>
      </div>
      <div className="st-turn-sources">
        <button
          type="button"
          className={`st-turn-source${showingSample ? ' selected' : ''}`}
          aria-pressed={showingSample}
          data-testid="turnaround-show-sample"
          data-selected={showingSample ? 'true' : 'false'}
          disabled={status === 'loading'}
          onClick={() => void useTurnaroundGeneration.getState().showSample()}
        >
          <span className="st-turn-source-name">Bundled sample</span>
          <span className="st-fine st-mono">fox-turnaround · keyless</span>
        </button>
        {library.items.map((item) => {
          const selected = item.id === shownId;
          return (
            <button
              key={item.id}
              type="button"
              className={`st-turn-source${selected ? ' selected' : ''}`}
              aria-pressed={selected}
              data-testid={`turnaround-library-open-${item.id}`}
              data-project-id={item.id}
              data-selected={selected ? 'true' : 'false'}
              disabled={opening !== null}
              onClick={() => void useTurnaroundGeneration.getState().openSaved(item.id)}
            >
              <span className="st-turn-source-thumb st-checker">
                <BlobImage blob={item.thumbnail} alt={`${item.name} thumbnail`} />
              </span>
              <span className="st-turn-source-name">{opening === item.id ? 'Opening…' : item.name}</span>
              <span className="st-fine st-mono">from {item.referenceName}</span>
            </button>
          );
        })}
      </div>
      {library.status === 'ready' && library.items.length === 0 && (
        <p className="st-fine" data-testid="turnaround-library-empty">
          No saved turnarounds yet. A generated turnaround is saved here and in the Project Library.
        </p>
      )}
      {library.error && (
        <p className="st-notice" role="alert" data-testid="turnaround-library-error">
          {library.error}
        </p>
      )}
      {openError && (
        <p className="st-notice" role="alert" data-testid="turnaround-open-error">
          {openError}
        </p>
      )}
    </section>
  );
}
