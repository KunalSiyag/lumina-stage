import { hrefFor } from '../router';
import type { GenerationFailure } from './failure';

interface GenerationErrorProps {
  /** Test ids are `<prefix>-error`, `<prefix>-error-message` and so on. */
  prefix: string;
  failure: GenerationFailure;
  /** Text that says what the failure did not touch; omitted when there is nothing to protect yet. */
  kept: string | null;
  /** The local, keyless way forward offered for a missing key, a quota or an auth failure. */
  fallback: { label: string; disabled: boolean; onUse: () => void };
  onOpenKey: () => void;
  onDismiss: () => void;
}

/** An honest, final answer to a generation attempt: what happened, what Google said, what was kept, what to do next. */
export function GenerationError({ prefix, failure, kept, fallback, onOpenKey, onDismiss }: GenerationErrorProps) {
  const { kind } = failure;
  const sentToGoogle = kind !== 'missing_key' && kind !== 'busy' && kind !== 'local';
  return (
    <div className="st-banner error" role="alert" data-testid={`${prefix}-error`} data-kind={kind}>
      <p data-testid={`${prefix}-error-message`}>{failure.message}</p>
      {sentToGoogle && (
        <p className="st-mono st-fine" data-testid={`${prefix}-error-meta`}>
          Gemini
          {failure.status !== null ? ` · HTTP ${failure.status}` : ''}
          {failure.code ? ` · ${failure.code}` : ''}
        </p>
      )}
      {failure.upstreamMessage && (
        <p className="st-fine" data-testid={`${prefix}-error-upstream`}>
          Google said: {failure.upstreamMessage}
        </p>
      )}
      {kept && <p data-testid={`${prefix}-error-kept`}>{kept}</p>}
      <div className="st-row">
        {(kind === 'missing_key' || kind === 'auth') && (
          <button type="button" className="st-btn" data-testid={`${prefix}-error-key`} onClick={onOpenKey}>
            Open the key panel
          </button>
        )}
        {(kind === 'missing_key' || kind === 'quota' || kind === 'auth') && (
          <button type="button" className="st-btn" data-testid={`${prefix}-error-sample`} disabled={fallback.disabled} onClick={fallback.onUse}>
            {fallback.label}
          </button>
        )}
        {kind === 'missing_key' && (
          <a className="st-btn" href={hrefFor('/samples')} data-testid={`${prefix}-error-library`}>
            Browse the sample library
          </a>
        )}
        <button type="button" className="st-btn" data-testid={`${prefix}-error-dismiss`} onClick={onDismiss}>
          Dismiss
        </button>
      </div>
    </div>
  );
}
