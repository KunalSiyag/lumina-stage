import { describe, expect, it } from 'vitest';
import {
  GeminiError,
  classifyHttpFailure,
  describeGeminiError,
  parseUpstreamError,
  redactSecret,
  type GeminiErrorKind,
} from '../../../../src/shared/gemini/errors';
import { ARRAY_SHAPED_400, OBJECT_SHAPED_429 } from './helpers';

describe('parseUpstreamError', () => {
  it('reads the object-shaped quota body', () => {
    expect(parseUpstreamError(JSON.stringify(OBJECT_SHAPED_429))).toEqual({
      code: 'too_many_requests',
      status: null,
      reason: null,
      message: OBJECT_SHAPED_429.error.message,
    });
  });

  it('reads the array-shaped invalid-key body with its numeric code and detail reason', () => {
    expect(parseUpstreamError(JSON.stringify(ARRAY_SHAPED_400))).toEqual({
      code: 400,
      status: 'INVALID_ARGUMENT',
      reason: 'API_KEY_INVALID',
      message: 'API key not valid. Please pass a valid API key.',
    });
  });

  it('reads the string error the dev proxy returns', () => {
    expect(parseUpstreamError('{"error":"Missing GEMINI_API_KEY."}')).toMatchObject({
      code: null,
      message: 'Missing GEMINI_API_KEY.',
    });
  });

  it('keeps the start of a non-JSON body as the message', () => {
    const html = '<html>' + 'x'.repeat(500) + '</html>';
    const parsed = parseUpstreamError(html);
    expect(parsed.code).toBeNull();
    expect(parsed.message).toHaveLength(300);
    expect(parsed.message?.startsWith('<html>')).toBe(true);
  });

  it('returns no message for an empty body', () => {
    expect(parseUpstreamError('').message).toBeNull();
  });
});

describe('classifyHttpFailure', () => {
  it('maps the object-shaped 429 to quota and keeps status, code and message', () => {
    const error = classifyHttpFailure(429, JSON.stringify(OBJECT_SHAPED_429));
    expect(error).toBeInstanceOf(GeminiError);
    expect(error).toMatchObject({
      kind: 'quota',
      status: 429,
      code: 'too_many_requests',
      upstreamCode: 'too_many_requests',
      upstreamMessage: OBJECT_SHAPED_429.error.message,
      message: OBJECT_SHAPED_429.error.message,
      noPaidAccess: true,
    });
  });

  it('flags the requests-per-day Free-Tier variant as no paid access too', () => {
    const body = { error: { message: 'Rate limit exceeded (limit: 0 requests per day on Free Tier).', code: 'too_many_requests' } };
    expect(classifyHttpFailure(429, JSON.stringify(body)).noPaidAccess).toBe(true);
  });

  it('does not claim no paid access for an ordinary rate limit', () => {
    const body = { error: { message: 'Too many requests, slow down (limit: 60 per minute).', code: 'too_many_requests' } };
    expect(classifyHttpFailure(429, JSON.stringify(body))).toMatchObject({ kind: 'quota', noPaidAccess: false });
  });

  it('maps the array-shaped invalid-key 400 to auth and keeps status, reason and message', () => {
    const error = classifyHttpFailure(400, JSON.stringify(ARRAY_SHAPED_400));
    expect(error).toMatchObject({
      kind: 'auth',
      status: 400,
      code: 'API_KEY_INVALID',
      upstreamCode: 400,
      upstreamStatus: 'INVALID_ARGUMENT',
      message: 'API key not valid. Please pass a valid API key.',
    });
  });

  it('maps a 401 from the dev proxy to auth', () => {
    expect(classifyHttpFailure(401, '{"error":"Missing GEMINI_API_KEY."}')).toMatchObject({
      kind: 'auth',
      status: 401,
      message: 'Missing GEMINI_API_KEY.',
    });
  });

  it('maps a validation error to http and keeps its upstream code', () => {
    const body = { error: { message: "The value '1k' is not supported for 'response_format.image_size'.", code: 'invalid_request' } };
    expect(classifyHttpFailure(400, JSON.stringify(body))).toMatchObject({
      kind: 'http',
      status: 400,
      code: 'invalid_request',
    });
  });

  it('maps a gateway failure with an HTML body to http and keeps the body text', () => {
    expect(classifyHttpFailure(502, '<html>Bad gateway</html>')).toMatchObject({
      kind: 'http',
      status: 502,
      message: '<html>Bad gateway</html>',
    });
  });

  it('gives an empty error body a message that names the status', () => {
    expect(classifyHttpFailure(500, '')).toMatchObject({
      kind: 'http',
      status: 500,
      message: 'Gemini request failed with HTTP 500',
    });
  });

  it('maps a safety block and an upstream no_image code', () => {
    const blocked = { error: { message: 'The prompt was blocked by safety filters.', code: 'safety_blocked' } };
    expect(classifyHttpFailure(400, JSON.stringify(blocked)).kind).toBe('safety');
    const noImage = { error: { message: 'The model returned no image.', code: 'no_image' } };
    expect(classifyHttpFailure(200, JSON.stringify(noImage)).kind).toBe('no_image');
  });
});

describe('describeGeminiError', () => {
  it('says plainly that a Free-Tier key has no paid access', () => {
    const error = classifyHttpFailure(429, JSON.stringify(OBJECT_SHAPED_429));
    expect(describeGeminiError(error)).toContain('no paid Nano Banana 3 access');
  });

  it('gives every kind its own non-empty text', () => {
    const kinds: GeminiErrorKind[] = ['missing_key', 'auth', 'quota', 'safety', 'no_image', 'timeout', 'network', 'busy', 'http'];
    const texts = kinds.map((kind) => describeGeminiError(new GeminiError(kind, `upstream ${kind}`)));
    expect(texts.every((text) => text.length > 10)).toBe(true);
    expect(new Set(texts).size).toBe(kinds.length);
  });
});

describe('redactSecret', () => {
  it('replaces every occurrence and ignores an empty secret', () => {
    expect(redactSecret('key=abc and abc again', 'abc')).toBe('key=[redacted] and [redacted] again');
    expect(redactSecret('unchanged', '')).toBe('unchanged');
  });
});
