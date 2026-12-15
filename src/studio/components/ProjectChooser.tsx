import '../library/library.css';
import { useEffect, useRef, useState } from 'react';
import { useLibrary } from '../library/libraryStore';
import { getProjectOpSeq, isCurrentProjectOp } from '../library/projectActions';
import { loadSampleForTool, loadSavedForTool } from '../library/projectLoader';
import type { ChosenSpriteProject } from '../library/types';
import { hrefFor } from '../router';
import { messageOf } from '../sprite/failure';
import { BlobImage } from './BlobImage';

export type ProjectChooserSelection =
  | { source: 'sample' }
  | { source: 'saved'; projectId: string }
  | null;

export interface ProjectChooserProps {
  /** Currently active selection, used to highlight the chosen card. */
  selected?: ProjectChooserSelection;
  /** Called with the decoded project (anchor, strips, aligned clips, settings) once loaded. */
  onSelect: (project: ChosenSpriteProject) => void;
  /** Optional error callback in addition to the inline alert banner. */
  onError?: (message: string) => void;
  /** Section heading label. */
  heading?: string;
  /** Include the built-in keyless Fox Mechanic sample option (default true). */
  includeSample?: boolean;
  sampleLabel?: string;
  sampleSublabel?: string;
  disabled?: boolean;
  /** Prefix for stable data-testid attributes (default `project-chooser`). */
  testIdPrefix?: string;
}

/**
 * Shared saved-project and keyless sample chooser for every tool that consumes sprites
 * (Relight, Playtest Arena, Pixel Pass, Exports). Reads saved projects directly from
 * IndexedDB via `useLibrary` without mutating the Sprite Generator's active editor state.
 */
export function ProjectChooser({
  selected = null,
  onSelect,
  onError,
  heading = 'SPRITE PROJECT',
  includeSample = true,
  sampleLabel = 'Fox Mechanic (sample)',
  sampleSublabel = 'idle 4f · walk 4f · jump 1f · keyless',
  disabled = false,
  testIdPrefix = 'project-chooser',
}: ProjectChooserProps) {
  const status = useLibrary((state) => state.status);
  const items = useLibrary((state) => state.items);
  const refresh = useLibrary((state) => state.refresh);
  const setThumbDims = useLibrary((state) => state.setThumbDims);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const mountedRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (status === 'idle') void refresh();
  }, [status, refresh]);

  const locked = disabled || busyKey !== null;

  async function pickSample() {
    if (locked) return;
    const startHash = window.location.hash;
    const startSeq = getProjectOpSeq();
    setBusyKey('sample');
    setError(null);
    try {
      const chosen = await loadSampleForTool();
      if (!mountedRef.current || window.location.hash !== startHash || !isCurrentProjectOp(startSeq)) return;
      onSelect(chosen);
    } catch (err) {
      if (!mountedRef.current) return;
      const msg = messageOf(err);
      setError(msg);
      onError?.(msg);
    } finally {
      if (mountedRef.current) setBusyKey(null);
    }
  }

  async function pickSaved(projectId: string) {
    if (locked) return;
    const startHash = window.location.hash;
    const startSeq = getProjectOpSeq();
    setBusyKey(projectId);
    setError(null);
    try {
      const chosen = await loadSavedForTool(projectId);
      if (!mountedRef.current || window.location.hash !== startHash || !isCurrentProjectOp(startSeq)) return;
      onSelect(chosen);
    } catch (err) {
      if (!mountedRef.current) return;
      const msg = messageOf(err);
      setError(msg);
      onError?.(msg);
    } finally {
      if (mountedRef.current) setBusyKey(null);
    }
  }

  return (
    <section
      className="st-panel st-source st-chooser"
      aria-label="Choose a sprite project"
      data-testid={testIdPrefix}
      data-busy={busyKey ?? ''}
      data-saved-count={items.length}
    >
      <div className="st-sec-head st-chooser-head">
        <span>{heading}</span>
        <span className="st-hint">
          {items.length === 0 ? 'Sample ready · no saved projects yet' : `${items.length} saved in this browser`}
        </span>
      </div>

      {error && (
        <p className="st-banner error" role="alert" data-testid={`${testIdPrefix}-error`}>
          {error}
        </p>
      )}

      <div className="st-chooser-list" data-testid={`${testIdPrefix}-list`}>
        {includeSample && (
          <button
            type="button"
            className={`st-chooser-item${selected?.source === 'sample' ? ' selected' : ''}`}
            aria-pressed={selected?.source === 'sample'}
            disabled={locked}
            data-testid={`${testIdPrefix}-sample`}
            data-selected={selected?.source === 'sample' ? 'true' : 'false'}
            onClick={() => void pickSample()}
          >
            <span className="st-checker st-chooser-thumb">
              <img src="demo/fox-anchor.png" alt="Fox Mechanic sample" width={702} height={768} />
            </span>
            <span className="st-chooser-info">
              <span className="st-chooser-name">{busyKey === 'sample' ? 'Building sample…' : sampleLabel}</span>
              <span className="st-chooser-sub st-mono">{sampleSublabel}</span>
            </span>
          </button>
        )}

        {items.map((item) => {
          const isSelected = selected?.source === 'saved' && selected.projectId === item.id;
          const isLoading = busyKey === item.id;
          return (
            <button
              key={item.id}
              type="button"
              className={`st-chooser-item${isSelected ? ' selected' : ''}`}
              aria-pressed={isSelected}
              disabled={locked}
              data-testid={`${testIdPrefix}-saved-${item.id}`}
              data-project-id={item.id}
              data-project-name={item.name}
              data-selected={isSelected ? 'true' : 'false'}
              onClick={() => void pickSaved(item.id)}
            >
              <span className="st-checker st-chooser-thumb">
                <BlobImage
                  blob={item.thumbnail}
                  alt={`${item.name} thumbnail`}
                  testId={`${testIdPrefix}-thumb-${item.id}`}
                  onDecoded={({ width, height }) => setThumbDims(item.id, width, height)}
                />
              </span>
              <span className="st-chooser-info">
                <span className="st-chooser-name">{isLoading ? 'Loading…' : item.name}</span>
                <span className="st-chooser-sub st-mono">
                  {item.clipCount} {item.clipCount === 1 ? 'clip' : 'clips'} · {item.frameCount}{' '}
                  {item.frameCount === 1 ? 'frame' : 'frames'}
                </span>
              </span>
            </button>
          );
        })}
      </div>

      {status === 'ready' && items.length === 0 && (
        <p className="st-fine" data-testid={`${testIdPrefix}-empty-saved`}>
          Save a project in the <a href={hrefFor('/sprites')}>Sprite Generator</a> to open it here.
        </p>
      )}
    </section>
  );
}
