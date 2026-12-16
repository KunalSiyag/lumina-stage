import {
  GEMINI_MODEL,
  type AspectRatio,
  type GeminiRequest,
  type ImageInput,
  type ImageInputItem,
  type ImageSize,
  type InputItem,
  type InputMimeType,
  type InteractionBody,
  type ReferenceType,
  type ThinkingLevel,
} from './types';

export const MAX_INPUT_IMAGES = 14;
export const MAX_CHARACTER_REFERENCES = 4;
export const MIN_STRIP_FRAMES = 4;
export const MAX_STRIP_FRAMES = 8;

const INPUT_MIME_TYPES: readonly string[] = ['image/png', 'image/jpeg', 'image/webp'];

/** Splits a `data:` URL into the raw base64 the API expects. */
export function imageInputFromDataUrl(dataUrl: string): ImageInput {
  const match = /^data:([a-zA-Z0-9.+/-]+);base64,(.+)$/s.exec(dataUrl);
  const mimeType = match?.[1];
  const data = match?.[2];
  if (!mimeType || !data || !INPUT_MIME_TYPES.includes(mimeType)) {
    throw new TypeError('Expected a base64 data URL of a PNG, JPEG or WebP image.');
  }
  return { mimeType: mimeType as InputMimeType, data };
}

function imageItem(image: ImageInput, referenceType?: ReferenceType): ImageInputItem {
  const item: ImageInputItem = { type: 'image', mime_type: image.mimeType, data: image.data };
  if (referenceType) item.annotations = [{ type: 'image_metadata', reference_type: referenceType }];
  return item;
}

function textItem(text: string): InputItem {
  return { type: 'text', text };
}

interface BodyOptions {
  input: InputItem[];
  imageSize: ImageSize;
  thinkingLevel: ThinkingLevel;
  aspectRatio?: AspectRatio;
  /** `auto` leaves the field out and lets the model decide. */
  background: 'transparent' | 'opaque' | 'auto';
  textAndImage?: boolean;
}

function buildBody(options: BodyOptions): InteractionBody {
  const body: InteractionBody = {
    model: GEMINI_MODEL,
    input: options.input,
    // Stored interactions are retained for 55 days; every call here is self-contained.
    store: false,
    generation_config: { thinking_level: options.thinkingLevel },
    response_format: {
      type: 'image',
      ...(options.background === 'auto' ? {} : { background: options.background }),
      mime_type: 'image/png',
      ...(options.aspectRatio ? { aspect_ratio: options.aspectRatio } : {}),
      image_size: options.imageSize,
    },
  };
  if (options.textAndImage) body.response_modalities = ['text', 'image'];
  return body;
}

function assemble(
  operation: GeminiRequest['operation'],
  body: InteractionBody,
  imageSize: ImageSize,
): GeminiRequest {
  const referenceCount = body.input.filter((item) => item.type === 'image').length;
  if (referenceCount > MAX_INPUT_IMAGES) {
    throw new RangeError(`A request carries at most ${MAX_INPUT_IMAGES} images, got ${referenceCount}.`);
  }
  return { operation, body, imageSize, referenceCount };
}

// Prompts describe only the subject: backdrop words ("checkerboard", "white background",
// "transparent background") make the model paint a backdrop instead of leaving alpha empty.

export interface AnchorRequestOptions {
  prompt: string;
  /** Up to four images of the same character, used as identity references. */
  references?: ImageInput[];
}

/** One neutral full-body pose on transparency: the identity reference for every later call. */
export function buildAnchorRequest({ prompt, references = [] }: AnchorRequestOptions): GeminiRequest {
  if (references.length > MAX_CHARACTER_REFERENCES) {
    throw new RangeError(`At most ${MAX_CHARACTER_REFERENCES} character references are allowed.`);
  }
  const lines = [
    prompt.trim(),
    'A single full-body character reference for a 2D game sprite: neutral relaxed standing pose, the whole figure visible with margin on every side, crisp silhouette edges, no cast shadow, no text.',
  ];
  if (references.length > 0) {
    lines.push(
      'The attached images show the character: keep the same design, proportions, palette and outline style.',
    );
  }
  const body = buildBody({
    input: [textItem(lines.join('\n')), ...references.map((image) => imageItem(image))],
    imageSize: '1K',
    thinkingLevel: 'medium',
    aspectRatio: '1:1',
    background: 'transparent',
  });
  return assemble('anchor', body, '1K');
}

/** Four frames fit a 4:1 canvas; five to eight use the 8:1 canvas. */
export function stripAspectRatio(frameCount: number): '4:1' | '8:1' {
  return frameCount <= 4 ? '4:1' : '8:1';
}

export interface StripRequestOptions {
  /** What the animation shows, for example "a walk cycle". */
  prompt: string;
  frameCount: number;
  anchor: ImageInput;
  /** Locally drawn equal cells with one ground line, in the same aspect ratio as the output. */
  layoutGuide: ImageInput;
}

/** One row of animation frames at 2K, with the approved anchor and the layout guide as references. */
export function buildStripRequest({ prompt, frameCount, anchor, layoutGuide }: StripRequestOptions): GeminiRequest {
  if (!Number.isInteger(frameCount) || frameCount < MIN_STRIP_FRAMES || frameCount > MAX_STRIP_FRAMES) {
    throw new RangeError(`A strip holds ${MIN_STRIP_FRAMES} to ${MAX_STRIP_FRAMES} frames, got ${frameCount}.`);
  }
  const text = [
    prompt.trim(),
    'Image 1 is the approved character reference: keep the exact same design, proportions, palette and outline style in every frame.',
    'Image 2 is a layout guide only: its equal cells and ground line show where each frame goes. Do not draw the guide, its cell borders or its ground line.',
    `Draw exactly ${frameCount} animation frames in one horizontal row, one pose per cell, left to right. Keep the same scale and the same ground line in every frame, keep the whole figure inside its cell with margin, never let a frame overlap its neighbour, and add no text or labels.`,
  ].join('\n');
  const body = buildBody({
    input: [textItem(text), imageItem(anchor), imageItem(layoutGuide)],
    imageSize: '2K',
    thinkingLevel: 'high',
    aspectRatio: stripAspectRatio(frameCount),
    background: 'transparent',
  });
  return assemble('strip', body, '2K');
}

export interface RepairRequestOptions {
  /** What the repaired frame should show. */
  prompt: string;
  /** The strip PNG to edit. */
  strip: ImageInput;
  /** Lossless PNG, same pixel size as the strip: white marks the one cell to redraw, black is kept. */
  mask: ImageInput;
  anchor?: ImageInput;
  imageSize?: ImageSize;
  /** Defaults to true so sprite strip repairs request transparent PNG output. */
  transparent?: boolean;
}

/** Masked edit over exactly one cell: pixels outside the mask are locked by the API. */
export function buildRepairRequest({
  prompt,
  strip,
  mask,
  anchor,
  imageSize = '2K',
  transparent = true,
}: RepairRequestOptions): GeminiRequest {
  const text = [
    prompt.trim(),
    'Image 1 is a strip of animation frames and image 2 is its mask: redraw only the masked cell.',
    ...(anchor
      ? ['Image 3 is the character reference: the redrawn frame must match its design, scale and ground line.']
      : []),
    'Leave everything outside the mask exactly as it is.',
  ].join('\n');
  const input = [
    imageItem(strip, 'base_image'),
    imageItem(mask, 'mask'),
    ...(anchor ? [imageItem(anchor)] : []),
    textItem(text),
  ];
  const body = buildBody({
    input,
    imageSize,
    thinkingLevel: 'medium',
    background: transparent ? 'transparent' : 'auto',
    textAndImage: true,
  });
  return assemble('repair', body, imageSize);
}

/** Normal maps follow the size policy: 1K by default, 2K for strips, never 4K or 8K. */
export type NormalMapImageSize = '1K' | '2K';

export interface NormalMapRequestOptions {
  /** The sprite or strip exactly as the project holds it. */
  source: ImageInput;
  imageSize?: NormalMapImageSize;
  /** True when the source is a strip of several animation frames. */
  multiFrame?: boolean;
}

/**
 * A camera-space normal map registered with the source. The colour convention is the one the local
 * converter decodes (left-facing is red), and the output is opaque because the sprite's own alpha masks it
 * locally. No aspect ratio is forced, so the output keeps the source's shape.
 */
export function buildNormalMapRequest({
  source,
  imageSize = '1K',
  multiFrame = false,
}: NormalMapRequestOptions): GeminiRequest {
  if (imageSize !== '1K' && imageSize !== '2K') {
    throw new RangeError(`A normal map is requested at 1K or 2K, got ${String(imageSize)}.`);
  }
  const text = [
    'Image 1 is a 2D game sprite. Paint its surface normal map in camera space, registered pixel for pixel with image 1.',
    'Keep the exact canvas, framing, silhouette and pose: do not move, crop, rescale, re-centre or redraw the figure, and add or remove nothing.',
    ...(multiFrame
      ? ['Image 1 holds several animation frames side by side: give each frame its own normal map in its own place.']
      : []),
    'Encode the unit normal of every pixel (x to the right, y up, z towards the viewer) as R = (1 - x) / 2, G = (1 + y) / 2, B = (1 + z) / 2, scaled to 0-255.',
    'So a surface facing the viewer is (128, 128, 255), facing left is (255, 128, 128), facing right is (0, 128, 128), facing up is (128, 255, 128) and facing down is (128, 0, 128).',
    'Show orientation only: leave out the lighting, shading, shadows, highlights, colours and textures of image 1. Blend smoothly over rounded forms and change sharply at hard edges.',
    'Every pixel outside the figure gets the viewer-facing value (128, 128, 255). No text.',
  ].join('\n');
  const body = buildBody({
    input: [textItem(text), imageItem(source)],
    imageSize,
    thinkingLevel: 'high',
    background: 'opaque',
  });
  return assemble('normal', body, imageSize);
}

/** Viewer and sheet order of a turnaround, clockwise from the back view as seen from above. */
export const TURNAROUND_VIEW_ORDER = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;

export type TurnaroundViewLabel = (typeof TURNAROUND_VIEW_ORDER)[number];

/** What each compass label means on screen: S faces the camera, N faces away, E faces screen-right. */
export const TURNAROUND_VIEW_DESCRIPTIONS: Record<TurnaroundViewLabel, string> = {
  N: 'back view, facing straight away from the viewer',
  NE: 'three-quarter back view, turned towards screen-right',
  E: 'side profile facing screen-right',
  SE: 'three-quarter front view, turned towards screen-right',
  S: 'front view, facing the viewer',
  SW: 'three-quarter front view, turned towards screen-left',
  W: 'side profile facing screen-left',
  NW: 'three-quarter back view, turned towards screen-left',
};

export const TURNAROUND_VIEW_COUNT = TURNAROUND_VIEW_ORDER.length;

function isViewLabel(label: string): label is TurnaroundViewLabel {
  return (TURNAROUND_VIEW_ORDER as readonly string[]).includes(label);
}

export interface TurnaroundRequestOptions {
  /** The approved character image every view must match. */
  reference: ImageInput;
  /** Eight equal cells with one ground line, drawn in the 8:1 output shape. */
  layoutGuide: ImageInput;
  /** Left-to-right order of the views on the returned sheet; each compass point exactly once. */
  directions?: readonly string[];
  /** Optional notes about the character. */
  prompt?: string;
}

/**
 * One 2K row of eight full-body views (the same 8:1 sheet a strip uses), with the approved reference as
 * identity and the layout guide for placement. The prompt names every view by its compass label so the
 * returned figures can be labelled by position.
 */
export function buildTurnaroundRequest({
  reference,
  layoutGuide,
  directions = TURNAROUND_VIEW_ORDER,
  prompt = '',
}: TurnaroundRequestOptions): GeminiRequest {
  const unknown = directions.filter((label) => !isViewLabel(label));
  if (directions.length !== TURNAROUND_VIEW_COUNT || unknown.length > 0 || new Set(directions).size !== TURNAROUND_VIEW_COUNT) {
    throw new RangeError(`A turnaround names each of the ${TURNAROUND_VIEW_COUNT} compass views once, got ${directions.join(', ') || 'none'}.`);
  }
  const views = (directions as readonly TurnaroundViewLabel[]).map(
    (label, index) => `${index + 1}. ${label} - ${TURNAROUND_VIEW_DESCRIPTIONS[label]}.`,
  );
  const lines = [
    ...(prompt.trim() === '' ? [] : [prompt.trim()]),
    'Image 1 is the approved character reference: keep the exact same design, proportions, palette and outline style in every view.',
    'Image 2 is a layout guide only: its equal cells and ground line show where each view goes. Do not draw the guide, its cell borders or its ground line.',
    `Draw a character turnaround: exactly ${TURNAROUND_VIEW_COUNT} full-body views of this character in one horizontal row, one view per cell, left to right in this order:`,
    ...views,
    'Use the same relaxed standing pose, the same scale and the same ground line in every view. Keep the whole figure inside its cell with margin, never let two views touch or overlap, and add no text, labels or arrows.',
  ];
  const body = buildBody({
    input: [textItem(lines.join('\n')), imageItem(reference), imageItem(layoutGuide)],
    imageSize: '2K',
    thinkingLevel: 'high',
    aspectRatio: '8:1',
    background: 'transparent',
  });
  return assemble('turnaround', body, '2K');
}

export interface TileMaterialRequestOptions {
  /** What the material looks like, for example "mossy cobblestone". */
  prompt: string;
}

/**
 * One seamless square terrain material at 1K, opaque PNG, no references. The tile forge composes
 * the autotile set locally from what comes back; the model is never asked for a whole sheet.
 */
export function buildTileMaterialRequest({ prompt }: TileMaterialRequestOptions): GeminiRequest {
  const lines = [
    prompt.trim(),
    'A seamless tileable surface texture for a 2D game terrain, shown as one square tile.',
    'The pattern wraps perfectly in every direction: whatever leaves the left edge continues at the right edge, and whatever leaves the top edge continues at the bottom edge, with no visible seam.',
    'Fill the whole square edge to edge with detail at one uniform scale, evenly dense across the tile.',
    'Flat, even lighting with no vignette and no gradient towards any edge, no cast shadows, no border, no frame, no text, no watermark.',
  ];
  const body = buildBody({
    input: [textItem(lines.join('\n'))],
    imageSize: '1K',
    thinkingLevel: 'medium',
    aspectRatio: '1:1',
    background: 'opaque',
  });
  return assemble('tile', body, '1K');
}
