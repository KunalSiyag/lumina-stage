import { useEffect, useSyncExternalStore } from 'react';
import { formatUsd, getGeminiState, subscribeGemini } from '../../shared/gemini';
import { GenerationError } from '../sprite/GenerationError';
import { triggerFileDownload } from '../sprite/exportClient';
import { useLedgerStore } from '../sprite/ledgerStore';
import { useKeyStore } from '../state/keyStore';
import { useUi } from '../state/ui';
import { generateMaterial } from './materialGenerate';
import {
  TILE_ASPECT_RATIO,
  TILE_IMAGE_SIZE,
  TILE_REFERENCE_COUNT,
  tileRequestCostUsd,
} from './materialRequest';
import { useTiles } from './tilesStore';

/** The priced BYOK material call: prompt in, one honest outcome out, the sample always kept usable. */
export function MaterialGeneratePanel() {
  const prompt = useTiles((state) => state.prompt);
  const generation = useTiles((state) => state.generation);
  const material = useTiles((state) => state.material);
  const gemini = useSyncExternalStore(subscribeGemini, getGeminiState);
  const keyPresent = useKeyStore((state) => state.present);
  const devProxy = useKeyStore((state) => state.devProxy);
  const openKeyPanel = useUi((state) => state.openKeyPanel);
  const entries = useLedgerStore((state) => state.entries);
  const refreshLedger = useLedgerStore((state) => state.refresh);

  useEffect(() => {
    void refreshLedger();
  }, [refreshLedger, gemini.calls]);

  const running = generation.status === 'running';
  const locked = running || gemini.inFlight;
  const calls = entries.filter((entry) => entry.operation === 'tile');
  const keyText = keyPresent
    ? 'A key is saved in this browser.'
    : devProxy
      ? 'The local dev server holds a key.'
      : 'No key is saved in this browser. Generating needs one; the sample works without.';
  const { returned } = generation;

  return (
    <div className="st-tiles-generate">
      <section className="st-panel st-pad" aria-label="How the forge builds its tiles" data-testid="tiles-how-panel">
        <div className="st-sec-head">
          <span>HOW THE FORGE WORKS</span>
          <span className="st-hint">local composition</span>
        </div>
        <p className="st-fine st-tiles-note">
          One seamless material in, a full autotile set out. The model is only ever asked for the single square
          material; the 16-tile corner sheet and the 47-tile blob sheet are both composed here in your browser
          from that one texture, so no generation is spent on sheets.
        </p>
        <p className="st-fine st-tiles-note">
          The seam check measures the material's wrap on both axes before anything is composed, exactly the way the
          exported tiles are judged, and every download is read back before it is called done.
        </p>
      </section>

      <section className="st-panel st-pad st-tiles-gen" aria-label="Generate a material with Nano Banana 3" data-testid="tiles-generate-panel">
        <div className="st-sec-head">
          <span>GENERATE A MATERIAL</span>
          <span className="st-hint">NB3 · priced</span>
        </div>

        <label className="st-tiles-field">
          <span className="st-fine">Material description</span>
          <textarea
            className="st-input"
            rows={2}
            data-testid="tiles-prompt"
            value={prompt}
            disabled={locked}
            placeholder="For example: mossy cobblestone with soft green grass in the gaps"
            onChange={(event) => useTiles.getState().setPrompt(event.target.value)}
          />
        </label>

        <dl
          className="st-meta st-tiles-request"
          data-testid="tiles-generate-request"
          data-size={TILE_IMAGE_SIZE}
          data-aspect={TILE_ASPECT_RATIO}
          data-references={TILE_REFERENCE_COUNT}
        >
          <dt>Sends</dt>
          <dd>Your description only ({TILE_REFERENCE_COUNT} images)</dd>
          <dt>Asks for</dt>
          <dd className="st-mono">
            {TILE_IMAGE_SIZE} · {TILE_ASPECT_RATIO} · opaque PNG · seamless on both axes
          </dd>
        </dl>
        <p className="st-fine st-tiles-note">
          The returned texture is seam-checked, becomes the forge's material and re-composes both autotile layouts
          locally. Nothing is sent until you press the button, and the app never retries.
        </p>

        <div className="st-row">
          <button type="button" className="st-btn-accent" data-testid="tiles-generate" disabled={locked} onClick={() => void generateMaterial()}>
            {running ? 'Waiting for Google…' : `Generate material · about ${formatUsd(tileRequestCostUsd())}`}
          </button>
          <button type="button" className="st-btn" data-testid="tiles-generate-open-key" onClick={openKeyPanel}>
            Key panel
          </button>
        </div>
        <p className="st-fine" data-testid="tiles-generate-key-status">{keyText}</p>
        {gemini.inFlight && !running && <p className="st-fine">Another generation is running. Wait for it to finish.</p>}

        <div aria-live="polite" data-testid="tiles-generation" data-status={generation.status} data-attempts={generation.attempts}>
          {running && (
            <div className="st-progress" data-testid="tiles-generating">
              <span className="st-spinner" aria-hidden="true" />
              Request sent. Google can take up to 300 seconds; it stops after that.
            </div>
          )}
          {generation.status === 'succeeded' && generation.result && (
            <p className="st-notice ok" data-testid="tiles-generate-success" data-hash={generation.result.hash}>
              The generated material is in the forge now ({generation.result.width}×{generation.result.height}). Seam
              ratios {generation.result.horizontalRatio.toFixed(3)} H / {generation.result.verticalRatio.toFixed(3)} V —{' '}
              {generation.result.seamless ? 'seamless on both axes.' : 'seams detected: compose with care or try again.'}
            </p>
          )}
          {generation.failure && (
            <GenerationError
              prefix="tiles-generate"
              failure={generation.failure}
              kept="The bundled sample, the composed set and the painter were not changed."
              fallback={{
                label: 'Keep using the sample',
                disabled: false,
                onUse: () => {
                  useTiles.getState().dismissGeneration();
                  void useTiles.getState().loadSample();
                },
              }}
              onOpenKey={openKeyPanel}
              onDismiss={() => useTiles.getState().dismissGeneration()}
            />
          )}
          {returned && (
            <button
              type="button"
              className="st-btn"
              data-testid="tiles-generate-returned"
              onClick={() =>
                triggerFileDownload({ name: 'material-returned.png', mime: returned.mimeType, bytes: returned.bytes })
              }
            >
              Download what Google returned ({returned.width}×{returned.height})
            </button>
          )}
        </div>

        <div className="st-tiles-calls" data-testid="tiles-ledger" data-count={calls.length}>
          <div className="st-sec-head">
            <span>MATERIAL CALLS</span>
            <span className="st-hint">$0 charged on failure</span>
          </div>
          {calls.length === 0 ? (
            <p className="st-fine" data-testid="tiles-ledger-empty">
              No material calls yet. The sample adds none.
            </p>
          ) : (
            <ul>
              {calls.map((entry, index) => (
                <li
                  key={entry.id}
                  className="st-mono"
                  data-testid={`tiles-ledger-row-${index}`}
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

        {material?.source === 'generated' && (
          <button type="button" className="st-btn" data-testid="tiles-material-sample" onClick={() => void useTiles.getState().loadSample()}>
            Back to the bundled sample
          </button>
        )}
      </section>
    </div>
  );
}
