export const GEMINI_MODEL = 'gemini-nano-banana-3';
export const GEMINI_ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/interactions';
export const DEV_PROXY_URL = '/api/gemini-interactions';
export const DEV_STATUS_URL = '/api/gemini-status';
export const REQUEST_TIMEOUT_MS = 300_000;

export type ImageSize = '1K' | '2K' | '4K' | '8K';
export type AspectRatio = '1:1' | '4:1' | '8:1';
export type ThinkingLevel = 'minimal' | 'low' | 'medium' | 'high' | 'xhigh';
export type InputMimeType = 'image/png' | 'image/jpeg' | 'image/webp';
export type ReferenceType = 'base_image' | 'mask';

/** What a call is for; recorded in the ledger. */
export type GeminiOperation = 'anchor' | 'strip' | 'repair' | 'normal' | 'turnaround' | 'tile';

export interface ImageInput {
  mimeType: InputMimeType;
  /** Raw base64, without a `data:` prefix. */
  data: string;
}

export interface TextInputItem {
  type: 'text';
  text: string;
}

export interface ImageInputItem {
  type: 'image';
  mime_type: InputMimeType;
  data: string;
  annotations?: { type: 'image_metadata'; reference_type: ReferenceType }[];
}

export type InputItem = TextInputItem | ImageInputItem;

export interface ImageResponseFormat {
  type: 'image';
  background?: 'auto' | 'transparent' | 'opaque';
  mime_type: 'image/png';
  aspect_ratio?: AspectRatio;
  image_size: ImageSize;
}

/** `response_format` is a top-level field of the Interactions body, not part of `generation_config`. */
export interface InteractionBody {
  model: typeof GEMINI_MODEL;
  input: InputItem[];
  store: false;
  generation_config: { thinking_level: ThinkingLevel };
  response_format: ImageResponseFormat;
  response_modalities?: ('text' | 'image')[];
}

export interface GeminiRequest {
  operation: GeminiOperation;
  body: InteractionBody;
  imageSize: ImageSize;
  /** Number of image inputs sent with the request. */
  referenceCount: number;
}

export type GeminiKeySource = 'byok' | 'dev-proxy';

export interface GeneratedImage {
  mimeType: string;
  /** Raw base64, without a `data:` prefix. */
  data: string;
}

export interface LedgerEntry {
  id: string;
  operation: GeminiOperation;
  model: typeof GEMINI_MODEL;
  /** Epoch milliseconds at the moment the request was sent. */
  timestamp: number;
  durationMs: number;
  imageSize: ImageSize;
  referenceCount: number;
  source: GeminiKeySource;
  /** `null` when no HTTP response arrived (timeout, network failure). */
  httpStatus: number | null;
  /** Upstream error code, or `timeout` / `network` / `no_image` for local failures. `null` on success. */
  code: string | null;
  ok: boolean;
  estimatedCostUsd: number;
  /** Zero on every failure. */
  chargedCostUsd: number;
  thinkingTokens?: number;
  projectId?: string;
}

export interface GeminiResult {
  images: GeneratedImage[];
  texts: string[];
  interactionId: string | null;
  ledger: LedgerEntry;
}
