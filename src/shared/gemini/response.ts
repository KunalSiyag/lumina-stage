import { GeminiError, looksLikeSafetyBlock } from './errors';
import type { GeneratedImage } from './types';

export interface ParsedInteraction {
  id: string | null;
  status: string | null;
  images: GeneratedImage[];
  texts: string[];
  thinkingTokens?: number;
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * Collects every image the model returned, in order. Only `model_output` steps count:
 * `thought` steps can carry interim images that are not results.
 */
export function parseInteraction(value: unknown): ParsedInteraction {
  const body = record(value);
  const parsed: ParsedInteraction = {
    id: typeof body?.id === 'string' ? body.id : null,
    status: typeof body?.status === 'string' ? body.status : null,
    images: [],
    texts: [],
  };
  const steps = Array.isArray(body?.steps) ? body.steps : [];
  for (const rawStep of steps) {
    const step = record(rawStep);
    if (step?.type !== 'model_output' || !Array.isArray(step.content)) continue;
    for (const rawItem of step.content) {
      const item = record(rawItem);
      if (item?.type === 'image' && typeof item.data === 'string' && item.data !== '') {
        parsed.images.push({
          mimeType: typeof item.mime_type === 'string' ? item.mime_type : 'image/png',
          data: item.data,
        });
      } else if (item?.type === 'text' && typeof item.text === 'string' && item.text.trim() !== '') {
        parsed.texts.push(item.text);
      }
    }
  }
  const thoughtTokens = record(body?.usage)?.total_thought_tokens;
  if (typeof thoughtTokens === 'number') parsed.thinkingTokens = thoughtTokens;
  return parsed;
}

/** A completed response without an image is a failure, never a silent success. */
export function noImageError(parsed: ParsedInteraction): GeminiError {
  const said = parsed.texts.join(' ').trim();
  const blocked = looksLikeSafetyBlock(said);
  const parts = [
    blocked
      ? 'Nano Banana 3 declined to draw this request.'
      : 'Nano Banana 3 finished the request but returned no image.',
  ];
  if (said) parts.push(`It said: ${said.slice(0, 300)}`);
  if (parsed.status && parsed.status !== 'completed') parts.push(`Interaction status: ${parsed.status}.`);
  return new GeminiError(blocked ? 'safety' : 'no_image', parts.join(' '), {
    status: 200,
    code: blocked ? 'safety' : 'no_image',
    upstreamMessage: said || null,
  });
}
