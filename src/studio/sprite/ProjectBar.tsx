import { useSyncExternalStore } from 'react';
import { getGeminiState, subscribeGemini } from '../../shared/gemini';
import { useAnchorFlow } from './anchorFlow';
import { useEditorFlow } from './editorFlow';
import { usePreviewFlow } from './previewFlow';
import { useSprite } from './spriteStore';
import { useStripFlow } from './stripFlow';

/** Name, id and a way to start over for the project in progress. */
export function ProjectBar() {
  const name = useSprite((state) => state.name);
  const projectId = useSprite((state) => state.projectId);
  const origin = useSprite((state) => state.origin);
  const setName = useSprite((state) => state.setName);
  const reset = useSprite((state) => state.reset);
  const hasWork = useSprite((state) => state.anchor !== null || state.candidate !== null || state.strips.length > 0 || state.clips.length > 0);
  const anchorBusy = useAnchorFlow((state) => state.busy !== null || state.generation.status === 'running');
  const stripBusy = useStripFlow((state) => state.busy !== null || state.generation.status === 'running');
  const editorBusy = useEditorFlow((state) => state.busy !== null);
  const busy = anchorBusy || stripBusy || editorBusy;
  const gemini = useSyncExternalStore(subscribeGemini, getGeminiState);

  function startOver() {
    reset();
    useAnchorFlow.getState().reset();
    useStripFlow.getState().reset();
    useEditorFlow.getState().reset();
    usePreviewFlow.getState().reset();
  }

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
      </dl>
      <button
        type="button"
        className="st-btn"
        data-testid="sprite-reset"
        disabled={busy || gemini.inFlight || !hasWork}
        title="Forget the anchor and clips in this tab and begin a new project"
        onClick={startOver}
      >
        Start over
      </button>
    </section>
  );
}
