import '../library/library.css';
import { useEffect, useState } from 'react';
import { BlobImage } from '../components/BlobImage';
import { PageHeader } from '../components/PageHeader';
import { useLibrary } from '../library/libraryStore';
import { deleteSavedProject, openSavedProject, startNewProject, useProjectPersistence } from '../library/projectActions';
import { hrefFor } from '../router';

function formatSavedTime(timestamp: number): string {
  try {
    return new Date(timestamp).toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return String(timestamp);
  }
}

/** Saved projects stored in this browser's IndexedDB, with real thumbnails, reopen, and safe per-project delete. */
export function LibraryPage() {
  const status = useLibrary((state) => state.status);
  const error = useLibrary((state) => state.error);
  const items = useLibrary((state) => state.items);
  const activeProjectId = useLibrary((state) => state.activeProjectId);
  const busyProjectId = useLibrary((state) => state.busyProjectId);
  const deletingProjectId = useLibrary((state) => state.deletingProjectId);
  const refresh = useLibrary((state) => state.refresh);
  const setThumbDims = useLibrary((state) => state.setThumbDims);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [openError, setOpenError] = useState<string | null>(null);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const anyBusy = busyProjectId !== null || deletingProjectId !== null;
  const visibleError = error ?? openError;

  async function handleOpen(projectId: string) {
    if (anyBusy) return;
    setConfirmDeleteId(null);
    setOpenError(null);
    const result = await openSavedProject(projectId, { navigate: true, makeActive: true });
    if (!result.ok && !result.cancelled) {
      const message =
        useProjectPersistence.getState().error ??
        (result.notFound ? `Project "${projectId}" is no longer saved in this browser.` : 'Could not open saved project.');
      setOpenError(message);
    }
  }

  async function handleConfirmDelete(projectId: string) {
    if (anyBusy) return;
    await deleteSavedProject(projectId);
    setConfirmDeleteId((current) => (current === projectId ? null : current));
  }

  return (
    <div data-testid="page-library">
      <PageHeader
        crumb
        heading="Project Library"
        lead="Reopen sprite projects saved in this browser. Each card holds a real thumbnail derived from your saved art; deleting a project removes only that project and its assets."
      />

      <div className="st-lib-bar" data-testid="library-toolbar">
        <span className="st-chip" data-testid="library-count">
          {items.length === 0
            ? 'No saved projects'
            : `${items.length} saved ${items.length === 1 ? 'project' : 'projects'}`}
        </span>
        <button
          type="button"
          className="st-btn-accent"
          data-testid="library-new-project"
          disabled={anyBusy}
          onClick={() => void startNewProject({ navigate: true })}
        >
          New project
        </button>
        <a className="st-btn" href={hrefFor('/sprites')} data-testid="library-open-sprites">
          Open Sprite Generator
        </a>
        <a className="st-btn" href={hrefFor('/samples')} data-testid="library-open-samples">
          Sample Library
        </a>
      </div>

      {visibleError && (
        <div className="st-banner error" role="alert" data-testid="library-error">
          <p>{visibleError}</p>
        </div>
      )}

      {status === 'loading' && items.length === 0 ? (
        <div className="st-progress" role="status" data-testid="library-loading">
          <span className="st-spinner" aria-hidden="true" />
          Reading saved projects from this browser…
        </div>
      ) : items.length === 0 ? (
        <section className="st-panel st-lib-empty" data-testid="library-empty">
          <h2>No saved projects yet</h2>
          <p className="st-text">
            Build a character from a sample, an upload, or generation in the Sprite Generator, then press Save project to keep its
            anchor, strips, boxes, alignment, and preview settings in this browser.
          </p>
          <div className="st-row">
            <a className="st-btn-accent lg" href={hrefFor('/sprites')} data-testid="library-empty-sprites">
              Open Sprite Generator
            </a>
            <a className="st-btn lg" href={hrefFor('/samples')} data-testid="library-empty-samples">
              Browse Sample Library
            </a>
          </div>
        </section>
      ) : (
        <div className="st-lib-grid" data-testid="library-grid" data-count={items.length}>
          {items.map((item) => {
            const isActive = item.id === activeProjectId;
            const isOpening = busyProjectId === item.id;
            const isDeleting = deletingProjectId === item.id;
            const isConfirming = confirmDeleteId === item.id;

            return (
              <article
                key={item.id}
                className={`st-panel st-lib-card${isActive ? ' active' : ''}`}
                data-testid={`library-card-${item.id}`}
                data-project-id={item.id}
                data-project-name={item.name}
                data-active={isActive ? 'true' : 'false'}
              >
                <button
                  type="button"
                  className="st-checker st-lib-thumb-btn"
                  aria-label={`Open ${item.name}`}
                  disabled={anyBusy}
                  data-testid={`library-card-thumb-btn-${item.id}`}
                  onClick={() => void handleOpen(item.id)}
                >
                  <BlobImage
                    blob={item.thumbnail}
                    alt={`${item.name} thumbnail`}
                    className="st-lib-thumb"
                    testId={`library-thumb-${item.id}`}
                    onDecoded={({ width, height }) => setThumbDims(item.id, width, height)}
                  />
                </button>

                <div className="st-lib-body">
                  <div className="st-lib-head">
                    <h2 className="st-lib-title" data-testid={`library-card-title-${item.id}`}>
                      {item.name}
                    </h2>
                    {isActive && (
                      <span className="st-chip amber" data-testid={`library-card-active-${item.id}`}>
                        Active
                      </span>
                    )}
                  </div>

                  <p className="st-lib-meta st-mono" data-testid={`library-card-meta-${item.id}`}>
                    {item.clipCount} {item.clipCount === 1 ? 'clip' : 'clips'} · {item.frameCount}{' '}
                    {item.frameCount === 1 ? 'frame' : 'frames'} · {formatSavedTime(item.updatedAt)}
                  </p>
                  <p className="st-lib-id st-mono" data-testid={`library-card-id-${item.id}`}>
                    {item.id}
                  </p>

                  <div className="st-lib-actions">
                    <button
                      type="button"
                      className="st-btn-accent"
                      disabled={anyBusy}
                      data-testid={`library-open-${item.id}`}
                      onClick={() => void handleOpen(item.id)}
                    >
                      {isOpening ? 'Opening…' : 'Open'}
                    </button>
                    <button
                      type="button"
                      className="st-btn danger"
                      disabled={anyBusy}
                      data-testid={`library-delete-${item.id}`}
                      onClick={() => setConfirmDeleteId(isConfirming ? null : item.id)}
                    >
                      {isDeleting ? 'Deleting…' : 'Delete'}
                    </button>
                  </div>

                  {isConfirming && (
                    <div className="st-lib-confirm" role="region" aria-label={`Confirm deleting ${item.name}`} data-testid={`library-delete-confirm-box-${item.id}`}>
                      <p>Delete &ldquo;{item.name}&rdquo; and its saved images? Other projects are kept.</p>
                      <div className="st-row">
                        <button
                          type="button"
                          className="st-btn danger"
                          disabled={anyBusy}
                          data-testid={`library-delete-confirm-${item.id}`}
                          onClick={() => void handleConfirmDelete(item.id)}
                        >
                          {isDeleting ? 'Deleting…' : 'Confirm delete'}
                        </button>
                        <button
                          type="button"
                          className="st-btn"
                          disabled={anyBusy}
                          data-testid={`library-delete-cancel-${item.id}`}
                          onClick={() => setConfirmDeleteId(null)}
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
