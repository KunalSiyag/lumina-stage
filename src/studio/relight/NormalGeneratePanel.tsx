import { useEffect, useSyncExternalStore } from 'react';
import { formatUsd, getGeminiState, subscribeGemini } from '../../shared/gemini';
import { useKeyStore } from '../state/keyStore';
import { useUi } from '../state/ui';
import { GenerationError } from '../sprite/GenerationError';
import { useLedgerStore } from '../sprite/ledgerStore';
import { NORMAL_IMAGE_SIZE, NORMAL_REFERENCE_COUNT, normalRequestCostUsd } from './normalGeneration';
import { useRelight, type RelightSpriteMeta } from './relightStore';

interface NormalGeneratePanelProps {
  projectId: string;
  sprite: RelightSpriteMeta;
  hasMap: boolean;
  onGenerate: () => void;
  onUseFallback: () => void;
}

/** The explicit, priced Generate action for the selected sprite, its honest outcome, and this project's normal-map calls. */
export function NormalGeneratePanel({ projectId, sprite, hasMap, onGenerate, onUseFallback }: NormalGeneratePanelProps) {
  const generation = useRelight((state) => state.generation);
  const dismiss = useRelight((state) => state.dismissGeneration);
  const gemini = useSyncExternalStore(subscribeGemini, getGeminiState);
  const keyPresent = useKeyStore((state) => state.present);
  const devProxy = useKeyStore((state) => state.devProxy);
  const openKeyPanel = useUi((state) => state.openKeyPanel);
  const entries = useLedgerStore((state) => state.entries);
  const refresh = useLedgerStore((state) => state.refresh);

  useEffect(() => {
    void refresh();
  }, [refresh, projectId, gemini.calls]);

  const running = generation.status === 'running';
  const locked = running || gemini.inFlight;
  const size = NORMAL_IMAGE_SIZE[sprite.kind];
  const cost = formatUsd(normalRequestCostUsd(sprite.kind));
  const target = generation.target;
  const forOther = target !== null && (target.projectId !== projectId || target.spriteKey !== sprite.key);
  const calls = entries.filter((entry) => entry.operation === 'normal' && entry.projectId === projectId);
  const keyText = keyPresent ? 'A key is saved in this browser.' : devProxy ? 'The local dev server holds a key.' : 'No key is saved in this browser.';

  return (
    <section className="st-panel st-pad" aria-label="Generate a normal map with Nano Banana 3" data-testid="relight-generate-panel">
      <div className="st-sec-head"><span>GENERATE NORMAL MAP</span><span className="st-hint">NB3 · priced</span></div>
      <dl
        className="st-meta st-relight-request"
        data-testid="relight-generate-request"
        data-size={size}
        data-references={NORMAL_REFERENCE_COUNT}
        data-sprite={sprite.key}
      >
        <dt>Source</dt>
        <dd data-testid="relight-generate-source">{sprite.label} · {sprite.width}×{sprite.height}</dd>
        <dt>Returns</dt>
        <dd className="st-mono">{size} · opaque PNG · source shape</dd>
      </dl>
      <p className="st-fine st-relight-generate-note">
        Sends only the selected {sprite.kind} ({NORMAL_REFERENCE_COUNT} image). The map is resampled to the sprite and masked by its alpha here.
        Nothing is sent until you press the button, and the app never retries.
      </p>
      <div className="st-row">
        <button type="button" className="st-btn-accent st-relight-generate" data-testid="relight-generate" disabled={locked} onClick={onGenerate}>
          {running ? 'Waiting for Google…' : `Generate · about ${cost}`}
        </button>
        <button type="button" className="st-btn" data-testid="relight-generate-open-key" onClick={openKeyPanel}>
          Key panel
        </button>
      </div>
      <p className="st-fine" data-testid="relight-generate-key-status">{keyText}</p>
      {gemini.inFlight && !running && <p className="st-fine">Another generation is running. Wait for it to finish.</p>}

      <div
        aria-live="polite"
        data-testid="relight-generation"
        data-status={generation.status}
        data-attempts={generation.attempts}
        data-target={target?.spriteKey ?? ''}
      >
        {forOther && generation.status !== 'idle' && target && (
          <p className="st-fine" data-testid="relight-generate-target">For {target.label}</p>
        )}
        {running && (
          <div className="st-progress" data-testid="relight-generating">
            <span className="st-spinner" aria-hidden="true" />
            Request sent. Google can take up to 300 seconds; it stops after that.
          </div>
        )}
        {generation.notice && (
          <p className={`st-notice${generation.status === 'succeeded' ? ' ok' : ''}`} data-testid="relight-generate-notice">
            {generation.notice}
          </p>
        )}
        {generation.failure && (
          <GenerationError
            prefix="relight-generate"
            failure={generation.failure}
            kept={hasMap ? 'The current normal map, your imports and the other sprites were not changed.' : 'Your imports and the other sprites were not changed.'}
            fallback={{
              label: 'Use local inflation',
              disabled: false,
              onUse: () => {
                dismiss();
                onUseFallback();
              },
            }}
            onOpenKey={openKeyPanel}
            onDismiss={dismiss}
          />
        )}
      </div>

      <div className="st-relight-calls" data-testid="relight-ledger" data-count={calls.length}>
        <div className="st-sec-head"><span>NORMAL-MAP CALLS</span><span className="st-hint">$0 charged on failure</span></div>
        {calls.length === 0 ? (
          <p className="st-fine" data-testid="relight-ledger-empty">No normal-map calls for this project. Imports and local maps add none.</p>
        ) : (
          <ul>
            {calls.map((entry, index) => (
              <li
                key={entry.id}
                className="st-mono"
                data-testid={`relight-ledger-row-${index}`}
                data-operation={entry.operation}
                data-http-status={entry.httpStatus === null ? '' : String(entry.httpStatus)}
                data-code={entry.code ?? ''}
                data-charged-usd={String(entry.chargedCostUsd)}
              >
                <span>{entry.imageSize} · {entry.referenceCount} ref</span>
                <span>{entry.httpStatus !== null ? `HTTP ${entry.httpStatus}` : 'no response'}{entry.code ? ` · ${entry.code}` : entry.ok ? ' · ok' : ''}</span>
                <span>est. {formatUsd(entry.estimatedCostUsd)} · charged {formatUsd(entry.chargedCostUsd)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
