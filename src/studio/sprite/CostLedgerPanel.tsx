import { useEffect, useState, useSyncExternalStore } from 'react';
import { formatUsd, getGeminiState, subscribeGemini } from '../../shared/gemini';
import { summarizeLedger } from '../../shared/store';
import { useLedgerStore } from './ledgerStore';
import { useSprite } from './spriteStore';

type ScopeMode = 'auto' | 'project' | 'all';

function formatTimestamp(ms: number): string {
  try {
    return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch {
    return String(ms);
  }
}

/**
 * Displays the persisted IndexedDB cost ledger for anchor, strip, repair and normal-map generation attempts.
 * Sample selection and uploads add zero rows; failed calls record HTTP status/code and $0.0000 charged.
 */
export function CostLedgerPanel() {
  const projectId = useSprite((state) => state.projectId);
  const status = useLedgerStore((state) => state.status);
  const entries = useLedgerStore((state) => state.entries);
  const error = useLedgerStore((state) => state.error);
  const refresh = useLedgerStore((state) => state.refresh);
  const gemini = useSyncExternalStore(subscribeGemini, getGeminiState);
  const [scope, setScope] = useState<ScopeMode>('auto');

  useEffect(() => {
    void refresh();
  }, [refresh, projectId, gemini.calls, gemini.inFlight]);

  const projectEntries = entries.filter((entry) => entry.projectId === projectId);
  const resolvedScope: 'project' | 'all' =
    scope === 'project'
      ? 'project'
      : scope === 'all'
        ? 'all'
        : projectEntries.length > 0
          ? 'project'
          : entries.length > 0
            ? 'all'
            : 'project';

  const visibleEntries = resolvedScope === 'project' ? projectEntries : entries;
  const totals = summarizeLedger(visibleEntries);

  return (
    <section
      className="st-panel st-ledger"
      aria-label="Persisted generation cost ledger"
      data-testid="cost-ledger"
      data-scope={resolvedScope}
      data-count={visibleEntries.length}
      data-project-count={projectEntries.length}
      data-all-count={entries.length}
    >
      <div className="st-ledger-head">
        <div className="st-sec-head st-ledger-title">
          <span>GENERATION COST LEDGER (PERSISTED)</span>
          <span className="st-hint">Anchor · Strip · Repair · Normal · $0 charged on failure</span>
        </div>
        <div className="st-ledger-controls">
          <div className="st-seg" role="group" aria-label="Ledger scope">
            <button
              type="button"
              className={resolvedScope === 'project' ? 'active' : ''}
              aria-pressed={resolvedScope === 'project'}
              data-testid="cost-ledger-scope-project"
              onClick={() => setScope('project')}
            >
              This project ({projectEntries.length})
            </button>
            <button
              type="button"
              className={resolvedScope === 'all' ? 'active' : ''}
              aria-pressed={resolvedScope === 'all'}
              data-testid="cost-ledger-scope-all"
              onClick={() => setScope('all')}
            >
              All recorded ({entries.length})
            </button>
          </div>
          <button
            type="button"
            className="st-btn"
            data-testid="cost-ledger-refresh"
            disabled={status === 'loading'}
            onClick={() => void refresh()}
          >
            Refresh
          </button>
        </div>
      </div>

      <dl className="st-ledger-summary" data-testid="cost-ledger-summary">
        <div>
          <dt>Attempts</dt>
          <dd className="st-mono" data-testid="cost-ledger-calls">
            {totals.calls}
          </dd>
        </div>
        <div>
          <dt>Succeeded</dt>
          <dd className="st-mono" data-testid="cost-ledger-succeeded">
            {totals.succeeded}
          </dd>
        </div>
        <div>
          <dt>Failed</dt>
          <dd className="st-mono" data-testid="cost-ledger-failed">
            {totals.failed}
          </dd>
        </div>
        <div>
          <dt>Est. if paid</dt>
          <dd className="st-mono" data-testid="cost-ledger-estimated">
            {formatUsd(totals.estimatedCostUsd)}
          </dd>
        </div>
        <div>
          <dt>Charged</dt>
          <dd className="st-mono" data-testid="cost-ledger-charged">
            {formatUsd(totals.chargedCostUsd)}
          </dd>
        </div>
      </dl>

      {error && (
        <p className="st-banner error" role="alert" data-testid="cost-ledger-error">
          Could not read persisted ledger: {error}
        </p>
      )}

      {visibleEntries.length === 0 ? (
        <p className="st-fine st-ledger-empty" data-testid="cost-ledger-empty">
          No generation calls recorded yet. Sample selection, uploads, and local edits add zero generation entries.
        </p>
      ) : (
        <div className="st-box-list-wrap">
          <table className="st-box-table st-ledger-table" data-testid="cost-ledger-table">
            <thead>
              <tr>
                <th>Operation</th>
                <th>Model</th>
                <th>Size / Refs</th>
                <th>Timestamp</th>
                <th>Status</th>
                <th>Est. USD</th>
                <th>Charged</th>
              </tr>
            </thead>
            <tbody>
              {visibleEntries.map((entry, index) => (
                <tr
                  key={entry.id}
                  data-testid={`cost-ledger-row-${index}`}
                  data-entry-id={entry.id}
                  data-operation={entry.operation}
                  data-model={entry.model}
                  data-http-status={entry.httpStatus === null ? '' : String(entry.httpStatus)}
                  data-code={entry.code ?? ''}
                  data-charged-usd={String(entry.chargedCostUsd)}
                  data-project-id={entry.projectId ?? ''}
                >
                  <td>
                    <span className={`st-chip ${entry.ok ? 'ok' : 'amber'}`}>{entry.operation}</span>
                  </td>
                  <td className="st-mono">{entry.model}</td>
                  <td className="st-mono">
                    {entry.imageSize} · {entry.referenceCount} {entry.referenceCount === 1 ? 'ref' : 'refs'}
                  </td>
                  <td className="st-mono" title={new Date(entry.timestamp).toISOString()}>
                    {formatTimestamp(entry.timestamp)}
                  </td>
                  <td className="st-mono">
                    {entry.httpStatus !== null ? `HTTP ${entry.httpStatus}` : 'no response'}
                    {entry.code ? ` · ${entry.code}` : entry.ok ? ' · ok' : ''}
                  </td>
                  <td className="st-mono">{formatUsd(entry.estimatedCostUsd)}</td>
                  <td className="st-mono">{formatUsd(entry.chargedCostUsd)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
