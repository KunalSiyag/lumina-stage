import '../library/library.css';
import { useSyncExternalStore } from 'react';
import { getGeminiState, subscribeGemini } from '../../shared/gemini';
import { useLibrary } from '../library/libraryStore';
import { saveCurrentProject, startNewProject, useProjectPersistence } from '../library/projectActions';
import { canSaveProjectState } from '../library/projectCodec';
import { hrefFor, useRoute } from '../router';
import { useAnchorFlow } from './anchorFlow';
import { useEditorFlow } from './editorFlow';
import { useExportFlow } from './exportFlow';
import { useRepairFlow } from './repairFlow';
import { useSprite } from './spriteStore';
import { useStripFlow } from './stripFlow';

/** Name, id, save state, and start-over action for the project in progress. */
export function ProjectBar() {
  const route = useRoute();
  const sprite = useSprite();
  const { name, projectId, origin, saved, persisted, setName } = sprite;
  const hasWork =
    sprite.anchor !== null || sprite.candidate !== null || sprite.strips.length > 0 || sprite.clips.length > 0;
  const canSave = canSaveProjectState(sprite) && name.trim() !== '';

  const anchorBusy = useAnchorFlow((state) => state.busy !== null || state.generation.status === 'running');
  const stripBusy = useStripFlow((state) => state.busy !== null || state.generation.status === 'running');
  const editorBusy = useEditorFlow((state) => state.busy !== null);
  const repairBusy = useRepairFlow((state) => state.busy !== null || state.generation.status === 'running');
  const exportBusy = useExportFlow((state) => state.busyKind !== null);
  const saving = useProjectPersistence((state) => state.saving);
  const loading = useProjectPersistence((state) => state.loading);
  const libraryCount = useLibrary((state) => state.items.length);
  const busy = anchorBusy || stripBusy || editorBusy || repairBusy || exportBusy || saving || loading;
  const gemini = useSyncExternalStore(subscribeGemini, getGeminiState);

  const statusText = saving
    ? 'Saving…'
    : loading
      ? 'Opening…'
      : saved && persisted
        ? 'Saved'
        : persisted
          ? 'Unsaved changes'
          : 'Not saved';

  const statusClass = saved && persisted ? 'ok' : persisted ? 'amber' : '';

  const saveTitle =
    name.trim() === ''
      ? 'Enter a project name before saving'
      : !canSaveProjectState(sprite)
        ? 'Approve an anchor, load a sample, or import a strip before saving'
        : 'Save this project and its images to IndexedDB in this browser';

  return (
    <section className="st-panel st-projectbar" aria-label="Project in progress" data-testid="sprite-project">
      <div className="st-projectbar-name">
        <label className="st-label" htmlFor="st-sprite-name">
          <span>Project name</span>
        </label>
        <input
          id="st-sprite-name"
          className="st-input"
          type="text"
          maxLength={80}
          value={name}
          data-testid="sprite-name"
          onChange={(event) => setName(event.target.value)}
        />
      </div>
      <dl className="st-projectbar-facts">
        <dt>Project id</dt>
        <dd className="st-mono" data-testid="sprite-project-id">
          {projectId}
        </dd>
        <dt>Started from</dt>
        <dd data-testid="sprite-project-origin">{origin === 'sample-project' ? 'the sample project' : 'an empty project'}</dd>
        <dt>Storage</dt>
        <dd>
          <span
            className={`st-chip ${statusClass}`}
            data-testid="sprite-save-status"
            data-saved={saved ? 'true' : 'false'}
            data-persisted={persisted ? 'true' : 'false'}
          >
            {statusText}
          </span>
        </dd>
      </dl>
      <div className="st-projectbar-actions">
        <button
          type="button"
          className="st-btn-accent"
          data-testid="sprite-save"
          disabled={busy || gemini.inFlight || !canSave}
          title={saveTitle}
          onClick={() => void saveCurrentProject()}
        >
          {saving ? 'Saving…' : persisted ? 'Save changes' : 'Save project'}
        </button>
        <a className="st-btn" href={hrefFor('/library')} data-testid="sprite-open-library">
          {libraryCount > 0 ? `Project Library (${libraryCount})` : 'Project Library'}
        </a>
        <button
          type="button"
          className="st-btn"
          data-testid="sprite-reset"
          disabled={busy || gemini.inFlight || !hasWork}
          title="Begin a new empty project without deleting saved projects in your library"
          onClick={() => void startNewProject({ navigate: Boolean(route.params.projectId) })}
        >
          Start over
        </button>
      </div>
    </section>
  );
}
