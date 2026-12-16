import { useEffect, useSyncExternalStore } from 'react';
import { formatUsd, getGeminiState, subscribeGemini } from '../../shared/gemini';
import { ProjectChooser, type ProjectChooserSelection } from '../components/ProjectChooser';
import { RgbaCanvas } from '../components/RgbaCanvas';
import { GenerationError } from '../sprite/GenerationError';
import { useLedgerStore } from '../sprite/ledgerStore';
import { triggerFileDownload } from '../sprite/exportClient';
import { useKeyStore } from '../state/keyStore';
import { useUi } from '../state/ui';
import { TURNAROUND_DIRECTIONS } from './directions';
import { useTurnaroundGeneration } from './generationStore';
import { generateTurnaround } from './turnaroundGenerate';
import { TURNAROUND_ASPECT_RATIO, TURNAROUND_IMAGE_SIZE, TURNAROUND_REFERENCE_COUNT, turnaroundRequestCostUsd } from './turnaroundRequest';

/** Reference chooser, the priced Generate action, its honest outcome and the list of turnaround calls. */
export function TurnaroundGeneratePanel() {
  const reference = useTurnaroundGeneration((state) => state.reference);
  const referenceStatus = useTurnaroundGeneration((state) => state.referenceStatus);
  const referenceNotice = useTurnaroundGeneration((state) => state.referenceNotice);
  const prompt = useTurnaroundGeneration((state) => state.prompt);
  const generation = useTurnaroundGeneration((state) => state.generation);
  const gemini = useSyncExternalStore(subscribeGemini, getGeminiState);
  const keyPresent = useKeyStore((state) => state.present);
  const devProxy = useKeyStore((state) => state.devProxy);
  const openKeyPanel = useUi((state) => state.openKeyPanel);
  const entries = useLedgerStore((state) => state.entries);
  const refreshLedger = useLedgerStore((state) => state.refresh);

  useEffect(() => {
    void useTurnaroundGeneration.getState().loadDefaultReference();
  }, []);

  useEffect(() => {
    void refreshLedger();
  }, [refreshLedger, gemini.calls]);

  const running = generation.status === 'running';
  const locked = running || gemini.inFlight;
  const calls = entries.filter((entry) => entry.operation === 'turnaround');
  const selection: ProjectChooserSelection = reference
    ? reference.source === 'sample'
      ? { source: 'sample' }
      : { source: 'saved', projectId: reference.projectId }
    : null;
  const keyText = keyPresent
    ? 'A key is saved in this browser.'
    : devProxy
      ? 'The local dev server holds a key.'
      : 'No key is saved in this browser. Generating needs one; the sample works without.';
  const { returned } = generation;

  return (
    <div className="st-turn-generate">
      <ProjectChooser
        heading="REFERENCE"
        testIdPrefix="turnaround-ref"
        sampleSublabel="fox-anchor · keyless reference"
        selected={selection}
        disabled={locked}
        onSelect={(project) => useTurnaroundGeneration.getState().chooseProject(project)}
      />

      <section className="st-panel st-pad st-turn-gen" aria-label="Generate a turnaround with Nano Banana 3" data-testid="turnaround-generate-panel">
        <div className="st-sec-head">
          <span>GENERATE EIGHT VIEWS</span>
          <span className="st-hint">NB3 · priced</span>
        </div>

        <div
          className="st-turn-ref"
          data-testid="turnaround-ref-selected"
          data-source={reference?.source ?? ''}
          data-project-id={reference?.projectId ?? ''}
          data-hash={reference?.hash ?? ''}
        >
          <span className="st-turn-ref-thumb st-checker">
            {reference && <RgbaCanvas image={reference.image} label={`${reference.name} reference`} className="st-turn-ref-canvas" />}
          </span>
          <span className="st-turn-ref-info">
            <span className="st-turn-ref-name">
              {reference ? reference.name : referenceStatus === 'loading' ? 'Loading the sample reference…' : 'No reference chosen'}
            </span>
            <span className="st-fine st-mono">
              {reference ? `${reference.source === 'sample' ? 'bundled sample' : 'saved project'} · anchor ${reference.image.width}×${reference.image.height}` : 'Pick one on the left'}
            </span>
          </span>
        </div>
        {referenceNotice && (
          <p className="st-notice" role="status" data-testid="turnaround-ref-notice">
            {referenceNotice}
          </p>
        )}

        <label className="st-turn-field">
          <span className="st-fine">Character notes (optional)</span>
          <textarea
            className="st-input"
            rows={2}
            data-testid="turnaround-prompt"
            value={prompt}
            disabled={locked}
            placeholder="For example: keep the red scarf and the tool belt"
            onChange={(event) => useTurnaroundGeneration.getState().setPrompt(event.target.value)}
          />
        </label>

        <dl
          className="st-meta st-turn-request"
          data-testid="turnaround-generate-request"
          data-size={TURNAROUND_IMAGE_SIZE}
          data-aspect={TURNAROUND_ASPECT_RATIO}
          data-references={TURNAROUND_REFERENCE_COUNT}
          data-directions={TURNAROUND_DIRECTIONS.join(',')}
        >
          <dt>Sends</dt>
          <dd>The reference and an eight-cell layout guide ({TURNAROUND_REFERENCE_COUNT} images)</dd>
          <dt>Asks for</dt>
          <dd className="st-mono">
            {TURNAROUND_IMAGE_SIZE} · {TURNAROUND_ASPECT_RATIO} · transparent PNG · {TURNAROUND_DIRECTIONS.join(' ')}
          </dd>
        </dl>
        <p className="st-fine st-turn-note">
          The returned sheet is cut by its figures, saved as a new project and shown in the viewer. Nothing is sent until you press the
          button, and the app never retries.
        </p>

        <div className="st-row">
          <button type="button" className="st-btn-accent" data-testid="turnaround-generate" disabled={locked} onClick={() => void generateTurnaround()}>
            {running ? 'Waiting for Google…' : `Generate 8 views · about ${formatUsd(turnaroundRequestCostUsd())}`}
          </button>
          <button type="button" className="st-btn" data-testid="turnaround-generate-open-key" onClick={openKeyPanel}>
            Key panel
          </button>
        </div>
        <p className="st-fine" data-testid="turnaround-generate-key-status">{keyText}</p>
        {gemini.inFlight && !running && <p className="st-fine">Another generation is running. Wait for it to finish.</p>}

        <div aria-live="polite" data-testid="turnaround-generation" data-status={generation.status} data-attempts={generation.attempts}>
          {running && (
            <div className="st-progress" data-testid="turnaround-generating">
              <span className="st-spinner" aria-hidden="true" />
              Request sent. Google can take up to 300 seconds; it stops after that.
            </div>
          )}
          {generation.status === 'succeeded' && generation.result && (
            <p className="st-notice ok" data-testid="turnaround-generate-success" data-project-id={generation.result.projectId}>
              Saved “{generation.result.name}” with eight views. It is in the viewer now, under Saved turnarounds and in the Project Library.
            </p>
          )}
          {generation.failure && (
            <GenerationError
              prefix="turnaround-generate"
              failure={generation.failure}
              kept="The viewer, the bundled sample and your saved projects were not changed."
              fallback={{
                label: 'Keep using the sample',
                disabled: false,
                onUse: () => {
                  useTurnaroundGeneration.getState().dismiss();
                  void useTurnaroundGeneration.getState().showSample();
                },
              }}
              onOpenKey={openKeyPanel}
              onDismiss={() => useTurnaroundGeneration.getState().dismiss()}
            />
          )}
          {returned && (
            <button
              type="button"
              className="st-btn"
              data-testid="turnaround-generate-returned"
              onClick={() => triggerFileDownload({ name: 'turnaround-returned.png', mime: returned.mimeType, bytes: returned.bytes })}
            >
              Download what Google returned ({returned.width}×{returned.height})
            </button>
          )}
        </div>

        <div className="st-turn-calls" data-testid="turnaround-ledger" data-count={calls.length}>
          <div className="st-sec-head">
            <span>TURNAROUND CALLS</span>
            <span className="st-hint">$0 charged on failure</span>
          </div>
          {calls.length === 0 ? (
            <p className="st-fine" data-testid="turnaround-ledger-empty">No turnaround calls yet. The sample and saved turnarounds add none.</p>
          ) : (
            <ul>
              {calls.map((entry, index) => (
                <li
                  key={entry.id}
                  className="st-mono"
                  data-testid={`turnaround-ledger-row-${index}`}
                  data-http-status={entry.httpStatus === null ? '' : String(entry.httpStatus)}
                  data-code={entry.code ?? ''}
                  data-charged-usd={String(entry.chargedCostUsd)}
                >
                  <span>{entry.imageSize} · {entry.referenceCount} refs</span>
                  <span>{entry.httpStatus !== null ? `HTTP ${entry.httpStatus}` : 'no response'}{entry.code ? ` · ${entry.code}` : entry.ok ? ' · ok' : ''}</span>
                  <span>est. {formatUsd(entry.estimatedCostUsd)} · charged {formatUsd(entry.chargedCostUsd)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>
    </div>
  );
}
