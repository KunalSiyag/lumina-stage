import { GeminiError, classifyHttpFailure, redactSecret, type GeminiErrorKind } from './errors';
import { resolveCredential, type Credential } from './keys';
import { estimateCostUsd } from './pricing';
import { noImageError, parseInteraction, type ParsedInteraction } from './response';
import {
  DEV_PROXY_URL,
  GEMINI_ENDPOINT,
  GEMINI_MODEL,
  REQUEST_TIMEOUT_MS,
  type GeminiRequest,
  type GeminiResult,
  type LedgerEntry,
} from './types';

export interface GenerateOptions {
  /** Recorded on the ledger entry so a project can list its own calls. */
  projectId?: string;
}

export type LedgerHook = (entry: LedgerEntry) => void | Promise<void>;

export interface GeminiErrorSummary {
  kind: GeminiErrorKind;
  status: number | null;
  code: string | null;
  message: string;
}

export interface GeminiState {
  inFlight: boolean;
  /** Calls that reached the network; `missing_key` and `busy` refusals are not counted. */
  calls: number;
  lastError: GeminiErrorSummary | null;
}

let inFlight = false;
let ledgerHook: LedgerHook | null = null;
let state: GeminiState = { inFlight: false, calls: 0, lastError: null };
const listeners = new Set<() => void>();

function commit(patch: Partial<GeminiState>): void {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
}

/** Where ledger entries go; the store registers itself here. Pass `null` to detach. */
export function setLedgerHook(hook: LedgerHook | null): void {
  ledgerHook = hook;
}

/** A stable snapshot: the same object until something changes (safe for `useSyncExternalStore`). */
export function getGeminiState(): GeminiState {
  return state;
}

export function subscribeGemini(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function summarize(error: GeminiError): GeminiErrorSummary {
  return { kind: error.kind, status: error.status, code: error.code, message: error.message };
}

function newId(): string {
  return typeof globalThis.crypto?.randomUUID === 'function'
    ? globalThis.crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function messageOf(value: unknown): string {
  return value instanceof Error ? value.message : String(value);
}

async function recordLedger(entry: LedgerEntry): Promise<void> {
  commit({ calls: state.calls + 1 });
  if (!ledgerHook) return;
  try {
    await ledgerHook(entry);
  } catch (error) {
    // A failing ledger must not discard a generation that was already paid for.
    console.warn(`Gemini ledger hook failed: ${messageOf(error)}`);
  }
}

async function send(
  request: GeminiRequest,
  credential: Credential,
  options: GenerateOptions,
): Promise<GeminiResult> {
  const secret = credential.source === 'byok' ? credential.key : '';
  // Direct browser calls may send only these two headers: any other one (for example
  // Api-Revision) fails Google's CORS preflight. The dev proxy adds the key server-side.
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (credential.source === 'byok') headers['x-goog-api-key'] = credential.key;
  const url = credential.source === 'byok' ? GEMINI_ENDPOINT : DEV_PROXY_URL;

  const startedAt = Date.now();
  const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  let httpStatus: number | null = null;
  let parsed: ParsedInteraction | null = null;
  let failure: GeminiError | null = null;

  try {
    // Looked up per call so a test or an embedder can swap `globalThis.fetch`.
    const response = await globalThis.fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(request.body),
      signal,
    });
    httpStatus = response.status;
    const text = redactSecret(await response.text(), secret);
    if (!response.ok) {
      failure = classifyHttpFailure(response.status, text);
    } else {
      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch (cause) {
        throw new GeminiError('http', 'Google answered with a body that is not JSON.', {
          status: response.status,
          code: 'invalid_response',
          cause,
        });
      }
      parsed = parseInteraction(json);
      if (parsed.images.length === 0) failure = noImageError(parsed);
    }
  } catch (cause) {
    if (cause instanceof GeminiError) {
      failure = cause;
    } else if (signal.aborted || (cause instanceof Error && cause.name === 'TimeoutError')) {
      failure = new GeminiError(
        'timeout',
        `Gemini request timed out after ${REQUEST_TIMEOUT_MS / 1000} s.`,
        { status: httpStatus, code: 'timeout', cause },
      );
    } else {
      failure = new GeminiError('network', `Could not reach Google: ${redactSecret(messageOf(cause), secret)}`, {
        status: httpStatus,
        code: 'network',
        cause,
      });
    }
  }

  const imageCount = parsed?.images.length ?? 0;
  const entry: LedgerEntry = {
    id: newId(),
    operation: request.operation,
    model: GEMINI_MODEL,
    timestamp: startedAt,
    durationMs: Date.now() - startedAt,
    imageSize: request.imageSize,
    referenceCount: request.referenceCount,
    source: credential.source,
    httpStatus,
    code: failure ? (failure.code ?? failure.kind) : null,
    ok: failure === null,
    estimatedCostUsd: estimateCostUsd(request),
    chargedCostUsd: failure ? 0 : estimateCostUsd({ ...request, imageCount }),
    ...(parsed?.thinkingTokens === undefined ? {} : { thinkingTokens: parsed.thinkingTokens }),
    ...(options.projectId === undefined ? {} : { projectId: options.projectId }),
  };
  await recordLedger(entry);

  if (failure) throw failure;
  return {
    images: parsed?.images ?? [],
    texts: parsed?.texts ?? [],
    interactionId: parsed?.id ?? null,
    ledger: entry,
  };
}

/**
 * Runs one Nano Banana 3 call. One call at a time (a second is refused as `busy`), a 300 s timeout,
 * never an automatic retry. Every call that reaches the network is recorded once on the ledger.
 */
export async function generate(request: GeminiRequest, options: GenerateOptions = {}): Promise<GeminiResult> {
  
  if (inFlight) throw new GeminiError('busy', 'A generation is already running.', { code: 'busy' });
  inFlight = true;
  commit({ inFlight: true });
  try {
    const credential = await resolveCredential();
    if (!credential) {
      throw new GeminiError('missing_key', 'No Gemini API key is available.', { code: 'missing_key' });
    }
    const result = await send(request, credential, options);
    commit({ lastError: null });
    return result;
  } catch (error) {
    const failure =
      error instanceof GeminiError
        ? error
        : new GeminiError('network', `Unexpected failure: ${messageOf(error)}`, { code: 'network', cause: error });
    commit({ lastError: summarize(failure) });
    throw failure;
  } finally {
    inFlight = false;
    commit({ inFlight: false });
  }
}
