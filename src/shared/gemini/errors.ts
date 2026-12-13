export type GeminiErrorKind =
  | 'missing_key'
  | 'auth'
  | 'quota'
  | 'safety'
  | 'no_image'
  | 'timeout'
  | 'network'
  | 'busy'
  | 'http';

export interface GeminiErrorInit {
  status?: number | null;
  code?: string | null;
  upstreamCode?: string | number | null;
  upstreamStatus?: string | null;
  upstreamMessage?: string | null;
  noPaidAccess?: boolean;
  cause?: unknown;
}

export class GeminiError extends Error {
  readonly kind: GeminiErrorKind;
  /** HTTP status of the response, or `null` when none arrived. */
  readonly status: number | null;
  /** Most specific upstream identifier: string code, else error reason, else status text, else numeric code. */
  readonly code: string | null;
  /** The code exactly as Google sent it (string in the object shape, number in the array shape). */
  readonly upstreamCode: string | number | null;
  readonly upstreamStatus: string | null;
  readonly upstreamMessage: string | null;
  /** True for the Free-Tier "limit: 0" quota body: the key can never generate with this model. */
  readonly noPaidAccess: boolean;

  constructor(kind: GeminiErrorKind, message: string, init: GeminiErrorInit = {}) {
    super(message, init.cause === undefined ? undefined : { cause: init.cause });
    this.name = 'GeminiError';
    this.kind = kind;
    this.status = init.status ?? null;
    this.code = init.code ?? null;
    this.upstreamCode = init.upstreamCode ?? null;
    this.upstreamStatus = init.upstreamStatus ?? null;
    this.upstreamMessage = init.upstreamMessage ?? null;
    this.noPaidAccess = init.noPaidAccess ?? false;
  }
}

export interface UpstreamError {
  code: string | number | null;
  status: string | null;
  reason: string | null;
  message: string | null;
}

const RAW_BODY_LIMIT = 300;

function str(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function errorReason(details: unknown): string | null {
  if (!Array.isArray(details)) return null;
  for (const detail of details) {
    const reason = str(asRecord(detail)?.reason);
    if (reason) return reason;
  }
  return null;
}

/**
 * Reads every error body seen from the live API and the dev proxy: the object shape
 * `{error:{message, code:'too_many_requests'}}`, the array shape `[{error:{code:400, status, message, details}}]`,
 * a string `{error:'...'}` from the proxy, and non-JSON bodies such as an HTML gateway page.
 */
export function parseUpstreamError(bodyText: string): UpstreamError {
  const empty: UpstreamError = { code: null, status: null, reason: null, message: null };
  let parsed: unknown;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    return { ...empty, message: bodyText.trim().slice(0, RAW_BODY_LIMIT) || null };
  }
  const envelope = asRecord(Array.isArray(parsed) ? parsed[0] : parsed);
  const error = envelope?.error;
  if (typeof error === 'string') return { ...empty, message: str(error) };
  const detail = asRecord(error);
  if (!detail) return { ...empty, message: bodyText.trim().slice(0, RAW_BODY_LIMIT) || null };
  const rawCode = detail.code;
  return {
    code: typeof rawCode === 'string' || typeof rawCode === 'number' ? rawCode : null,
    status: str(detail.status),
    reason: errorReason(detail.details),
    message: str(detail.message),
  };
}

const SAFETY_PATTERN = /safety|blocked|prohibited|policy violation|recitation/i;

export function looksLikeSafetyBlock(text: string): boolean {
  return SAFETY_PATTERN.test(text);
}

function isNoPaidAccess(status: number, message: string | null): boolean {
  return status === 429 && message !== null && /limit:\s*0\b/i.test(message) && /free tier/i.test(message);
}

/** Turns a non-2xx response into a typed error that keeps status, upstream code and the upstream message. */
export function classifyHttpFailure(status: number, bodyText: string): GeminiError {
  const upstream = parseUpstreamError(bodyText);
  const stringCode = typeof upstream.code === 'string' ? upstream.code : null;
  const code =
    stringCode ?? upstream.reason ?? upstream.status ?? (upstream.code === null ? null : String(upstream.code));
  const message = upstream.message ?? `Gemini request failed with HTTP ${status}`;
  const identifiers = [stringCode, upstream.reason, upstream.status].filter(Boolean).join(' ');
  const init: GeminiErrorInit = {
    status,
    code: code ?? String(status),
    upstreamCode: upstream.code,
    upstreamStatus: upstream.status,
    upstreamMessage: upstream.message,
  };

  if (/no_image/i.test(identifiers)) return new GeminiError('no_image', message, init);
  const authFailure =
    status === 401 ||
    status === 403 ||
    /API_KEY_INVALID|UNAUTHENTICATED|PERMISSION_DENIED/i.test(identifiers) ||
    (status === 400 && /api key (is )?(not valid|invalid|expired)/i.test(message));
  if (authFailure) return new GeminiError('auth', message, init);
  const quotaFailure =
    status === 429 || status === 402 || /too_many_requests|RESOURCE_EXHAUSTED|quota/i.test(identifiers);
  if (quotaFailure) {
    return new GeminiError('quota', message, { ...init, noPaidAccess: isNoPaidAccess(status, upstream.message) });
  }
  if (looksLikeSafetyBlock(identifiers) || (status === 400 && looksLikeSafetyBlock(message))) {
    return new GeminiError('safety', message, init);
  }
  return new GeminiError('http', message, init);
}

/** User-facing text for each error kind; never an endless spinner, never a fake success. */
export function describeGeminiError(error: GeminiError): string {
  switch (error.kind) {
    case 'missing_key':
      return 'No Gemini API key is set. Paste a key in the key panel to generate, or use the sample library.';
    case 'busy':
      return 'A generation is already running. Wait for it to finish.';
    case 'timeout':
      return 'Google did not answer within 300 seconds, so the request was stopped. Nothing was generated.';
    case 'network':
      return 'Could not reach Google. Check your connection and try again.';
    case 'auth':
      return `Google rejected the API key: ${error.upstreamMessage ?? error.message}`;
    case 'quota':
      return error.noPaidAccess
        ? 'This API key has no paid Nano Banana 3 access (the Free Tier limit is 0). Use a key from a paid Google project, or work with the sample library.'
        : `Quota or rate limit reached: ${error.upstreamMessage ?? error.message}`;
    case 'safety':
      return `Google blocked this request for safety reasons: ${error.upstreamMessage ?? error.message}`;
    case 'no_image':
      return error.message;
    case 'http':
      return `Google returned an error${error.status ? ` (HTTP ${error.status})` : ''}: ${error.message}`;
  }
}

/** Removes the secret from text that may echo it (upstream messages, fetch errors). */
export function redactSecret(text: string, secret: string): string {
  return secret === '' ? text : text.split(secret).join('[redacted]');
}
