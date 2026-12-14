import { GeminiError, describeGeminiError, type GeminiErrorKind } from '../../shared/gemini';

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** `local` marks a failure before any request was built or sent (for example the worker could not draw the guide). */
export type FailureKind = GeminiErrorKind | 'local';

export interface GenerationFailure {
  kind: FailureKind;
  status: number | null;
  code: string | null;
  /** What the page says: honest about the cause and about what was and was not sent. */
  message: string;
  /** The text Google returned, when it returned one. */
  upstreamMessage: string | null;
  /** True for the Free-Tier "limit: 0" quota body. */
  noPaidAccess: boolean;
}

export type GenerationOperation = 'anchor' | 'strip' | 'repair';

export interface GenerationAttempt {
  operation: GenerationOperation;
  at: number;
  /** `ok` or the failure kind. */
  outcome: 'ok' | FailureKind;
  status: number | null;
  code: string | null;
  /** False for `missing_key`, `busy` and `local`: nothing was sent, so the ledger has no entry. */
  reachedNetwork: boolean;
}

export type GenerationStatus = 'idle' | 'running' | 'succeeded' | 'failed';

export interface GenerationState {
  status: GenerationStatus;
  /** How many times Generate or Regenerate was pressed with a usable prompt. */
  attempts: number;
  lastPrompt: string | null;
  startedAt: number | null;
  finishedAt: number | null;
  failure: GenerationFailure | null;
  log: GenerationAttempt[];
}

export function idleGeneration(): GenerationState {
  return { status: 'idle', attempts: 0, lastPrompt: null, startedAt: null, finishedAt: null, failure: null, log: [] };
}

export function failureFrom(error: GeminiError): GenerationFailure {
  return {
    kind: error.kind,
    status: error.status,
    code: error.code,
    message:
      error.kind === 'missing_key'
        ? 'Generating needs a Google Gemini API key, and none is saved in this browser. Nothing was sent to Google.'
        : describeGeminiError(error),
    upstreamMessage: error.kind === 'missing_key' || error.kind === 'busy' ? null : error.upstreamMessage,
    noPaidAccess: error.noPaidAccess,
  };
}

export function localFailure(message: string): GenerationFailure {
  return { kind: 'local', status: null, code: null, message, upstreamMessage: null, noPaidAccess: false };
}

export function attemptFrom(operation: GenerationOperation, failure: GenerationFailure | null): GenerationAttempt {
  return {
    operation,
    at: Date.now(),
    outcome: failure ? failure.kind : 'ok',
    status: failure ? failure.status : 200,
    code: failure ? failure.code : null,
    reachedNetwork: failure === null || (failure.kind !== 'missing_key' && failure.kind !== 'busy' && failure.kind !== 'local'),
  };
}

/** Anything thrown while generating becomes a GeminiError so the page can show an honest state. */
export function asGeminiError(error: unknown): GeminiError {
  return error instanceof GeminiError ? error : new GeminiError('network', `Unexpected failure: ${messageOf(error)}`, { code: 'network', cause: error });
}
