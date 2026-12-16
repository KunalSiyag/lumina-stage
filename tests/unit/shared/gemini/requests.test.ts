import { describe, expect, it } from 'vitest';
import {
  buildAnchorRequest,
  buildNormalMapRequest,
  buildRepairRequest,
  buildStripRequest,
  buildTileMaterialRequest,
  buildTurnaroundRequest,
  imageInputFromDataUrl,
  stripAspectRatio,
  TURNAROUND_VIEW_ORDER,
} from '../../../../src/shared/gemini/requests';
import { MASK_INPUT, PNG_INPUT } from './helpers';

const BACKDROP_WORDS = /transparent background|checkerboard|white background|solid background/i;

function textOf(request: ReturnType<typeof buildAnchorRequest>): string {
  const item = request.body.input.find((entry) => entry.type === 'text');
  return item?.type === 'text' ? item.text : '';
}

describe('buildAnchorRequest', () => {
  it('asks for one 1K square transparent PNG with response_format at the top level', () => {
    const request = buildAnchorRequest({ prompt: 'A fox in a green scarf' });
    expect(request).toMatchObject({ operation: 'anchor', imageSize: '1K', referenceCount: 0 });
    expect(request.body).toMatchObject({
      model: 'gemini-nano-banana-3',
      store: false,
      generation_config: { thinking_level: 'medium' },
      response_format: {
        type: 'image',
        background: 'transparent',
        mime_type: 'image/png',
        aspect_ratio: '1:1',
        image_size: '1K',
      },
    });
    expect(request.body.generation_config).not.toHaveProperty('response_format');
    expect(textOf(request)).toContain('A fox in a green scarf');
  });

  it('puts the prompt first and attaches character references as plain images', () => {
    const request = buildAnchorRequest({ prompt: 'Same hero', references: [PNG_INPUT, PNG_INPUT] });
    expect(request.referenceCount).toBe(2);
    expect(request.body.input.map((item) => item.type)).toEqual(['text', 'image', 'image']);
    expect(request.body.input[1]).toEqual({ type: 'image', mime_type: 'image/png', data: PNG_INPUT.data });
  });

  it('refuses more than four character references', () => {
    expect(() => buildAnchorRequest({ prompt: 'x', references: Array(5).fill(PNG_INPUT) })).toThrow(RangeError);
  });

  it('never sends a revision header field or backdrop words', () => {
    const request = buildAnchorRequest({ prompt: 'A knight' });
    expect(JSON.stringify(request.body).toLowerCase()).not.toContain('api-revision');
    expect(textOf(request)).not.toMatch(BACKDROP_WORDS);
  });
});

describe('buildStripRequest', () => {
  const base = { prompt: 'A walk cycle', anchor: PNG_INPUT, layoutGuide: MASK_INPUT };

  it('maps four frames to 4:1 and five to eight frames to 8:1', () => {
    expect(stripAspectRatio(4)).toBe('4:1');
    expect(stripAspectRatio(5)).toBe('8:1');
    expect(stripAspectRatio(8)).toBe('8:1');
    expect(buildStripRequest({ ...base, frameCount: 4 }).body.response_format.aspect_ratio).toBe('4:1');
    expect(buildStripRequest({ ...base, frameCount: 6 }).body.response_format.aspect_ratio).toBe('8:1');
  });

  it('requests a 2K transparent PNG with the anchor and the layout guide, in that order', () => {
    const request = buildStripRequest({ ...base, frameCount: 8 });
    expect(request).toMatchObject({ operation: 'strip', imageSize: '2K', referenceCount: 2 });
    expect(request.body.response_format).toEqual({
      type: 'image',
      background: 'transparent',
      mime_type: 'image/png',
      aspect_ratio: '8:1',
      image_size: '2K',
    });
    expect(request.body.generation_config.thinking_level).toBe('high');
    expect(request.body.input.map((item) => item.type)).toEqual(['text', 'image', 'image']);
    expect(request.body.input[1]).toMatchObject({ data: PNG_INPUT.data });
    expect(request.body.input[2]).toMatchObject({ data: MASK_INPUT.data });
  });

  it('states the frame count and that the guide is layout only', () => {
    const text = textOf(buildStripRequest({ ...base, frameCount: 6 }));
    expect(text).toContain('A walk cycle');
    expect(text).toContain('exactly 6 animation frames');
    expect(text).toMatch(/layout guide only/i);
    expect(text).not.toMatch(BACKDROP_WORDS);
  });

  it.each([3, 9, 4.5, Number.NaN])('rejects %s frames', (frameCount) => {
    expect(() => buildStripRequest({ ...base, frameCount })).toThrow(RangeError);
  });
});

describe('buildRepairRequest', () => {
  it('sends the strip as base_image and the mask as mask, then the prompt', () => {
    const request = buildRepairRequest({ prompt: 'Fix the raised paw', strip: PNG_INPUT, mask: MASK_INPUT });
    expect(request).toMatchObject({ operation: 'repair', imageSize: '2K', referenceCount: 2 });
    expect(request.body.input[0]).toMatchObject({
      type: 'image',
      data: PNG_INPUT.data,
      annotations: [{ type: 'image_metadata', reference_type: 'base_image' }],
    });
    expect(request.body.input[1]).toMatchObject({
      type: 'image',
      data: MASK_INPUT.data,
      annotations: [{ type: 'image_metadata', reference_type: 'mask' }],
    });
    expect(request.body.input[2]).toMatchObject({ type: 'text' });
    expect(request.body.response_modalities).toEqual(['text', 'image']);
    expect(request.body.response_format).toEqual({
      type: 'image',
      background: 'transparent',
      mime_type: 'image/png',
      image_size: '2K',
    });
    expect(textOf(request)).not.toMatch(BACKDROP_WORDS);
    expect(JSON.stringify(request.body).toLowerCase()).not.toContain('api-revision');
  });

  it('allows opting out of transparent output for opaque edits', () => {
    const request = buildRepairRequest({
      prompt: 'Fix seam',
      strip: PNG_INPUT,
      mask: MASK_INPUT,
      transparent: false,
    });
    expect(request.body.response_format).toEqual({ type: 'image', mime_type: 'image/png', image_size: '2K' });
  });

  it('adds the anchor as an unannotated reference and counts it', () => {
    const request = buildRepairRequest({
      prompt: 'Fix it',
      strip: PNG_INPUT,
      mask: MASK_INPUT,
      anchor: PNG_INPUT,
      imageSize: '1K',
    });
    expect(request).toMatchObject({ referenceCount: 3, imageSize: '1K' });
    expect(request.body.input[2]).toEqual({ type: 'image', mime_type: 'image/png', data: PNG_INPUT.data });
    expect(textOf(request)).toContain('Image 3 is the character reference');
  });
});

describe('buildNormalMapRequest', () => {
  it('sends the selected source as the only image and asks for an opaque 1K PNG with the source framing', () => {
    const request = buildNormalMapRequest({ source: PNG_INPUT });
    expect(request).toMatchObject({ operation: 'normal', imageSize: '1K', referenceCount: 1 });
    expect(request.body).toMatchObject({ model: 'gemini-nano-banana-3', store: false });
    expect(request.body.generation_config).toEqual({ thinking_level: 'high' });
    expect(request.body.response_format).toEqual({
      type: 'image',
      background: 'opaque',
      mime_type: 'image/png',
      image_size: '1K',
    });
    expect(request.body.response_format).not.toHaveProperty('aspect_ratio');
    expect(request.body.input.map((item) => item.type)).toEqual(['text', 'image']);
    expect(request.body.input[1]).toEqual({ type: 'image', mime_type: 'image/png', data: PNG_INPUT.data });
    expect(request.body).not.toHaveProperty('response_modalities');
  });

  it('allows 2K for strips and refuses 4K and 8K', () => {
    expect(buildNormalMapRequest({ source: PNG_INPUT, imageSize: '2K' })).toMatchObject({
      imageSize: '2K',
      body: { response_format: { image_size: '2K' } },
    });
    for (const imageSize of ['4K', '8K'] as const) {
      expect(() => buildNormalMapRequest({ source: PNG_INPUT, imageSize: imageSize as '2K' })).toThrow(RangeError);
    }
  });

  it('states the camera-space convention the local converter decodes and asks to keep geometry and framing', () => {
    const text = textOf(buildNormalMapRequest({ source: PNG_INPUT }));
    expect(text).toContain('R = (1 - x) / 2');
    expect(text).toContain('G = (1 + y) / 2');
    expect(text).toContain('B = (1 + z) / 2');
    expect(text).toMatch(/facing left is \(255, 128, 128\)/);
    expect(text).toMatch(/facing right is \(0, 128, 128\)/);
    expect(text).toMatch(/do not move, crop, rescale/i);
    expect(text).toMatch(/pixel for pixel/i);
    expect(text).not.toMatch(BACKDROP_WORDS);
    expect(JSON.stringify(buildNormalMapRequest({ source: PNG_INPUT }).body).toLowerCase()).not.toContain('api-revision');
  });

  it('mentions animation frames only for a multi-frame source', () => {
    expect(textOf(buildNormalMapRequest({ source: PNG_INPUT }))).not.toMatch(/frames/i);
    expect(textOf(buildNormalMapRequest({ source: PNG_INPUT, imageSize: '2K', multiFrame: true }))).toMatch(
      /each frame/i,
    );
  });
});

describe('imageInputFromDataUrl', () => {
  it('splits a PNG data URL into mime type and raw base64', () => {
    expect(imageInputFromDataUrl('data:image/png;base64,AAAA')).toEqual({ mimeType: 'image/png', data: 'AAAA' });
  });

  it.each(['data:image/gif;base64,AAAA', 'data:image/png,AAAA', 'not a url', 'data:image/png;base64,'])(
    'rejects %s',
    (value) => {
      expect(() => imageInputFromDataUrl(value)).toThrow(TypeError);
    },
  );
});

describe('buildTurnaroundRequest', () => {
  it('asks for eight views in one 2K 8:1 transparent row with the reference and the layout guide', () => {
    const request = buildTurnaroundRequest({ reference: PNG_INPUT, layoutGuide: MASK_INPUT });
    expect(request).toMatchObject({ operation: 'turnaround', imageSize: '2K', referenceCount: 2 });
    expect(request.body).toMatchObject({
      model: 'gemini-nano-banana-3',
      store: false,
      generation_config: { thinking_level: 'high' },
      response_format: { type: 'image', background: 'transparent', mime_type: 'image/png', aspect_ratio: '8:1', image_size: '2K' },
    });
    const images = request.body.input.filter((entry) => entry.type === 'image');
    expect(images.map((entry) => entry.type === 'image' && entry.data)).toEqual([PNG_INPUT.data, MASK_INPUT.data]);
    expect(images.every((entry) => entry.type === 'image' && entry.annotations === undefined)).toBe(true);
    expect(request.body.input[0]?.type).toBe('text');
  });

  it('names exactly eight compass views left to right in viewer order', () => {
    const text = textOf(buildTurnaroundRequest({ reference: PNG_INPUT, layoutGuide: MASK_INPUT }));
    expect(TURNAROUND_VIEW_ORDER).toEqual(['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW']);
    expect(text).toMatch(/exactly 8/i);
    const positions = TURNAROUND_VIEW_ORDER.map((label, index) => text.indexOf(`${index + 1}. ${label} `));
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
    expect(text).toMatch(/layout guide only/i);
    expect(text).not.toMatch(BACKDROP_WORDS);
  });

  it('keeps optional character notes first and refuses a direction list that is not the eight compass points', () => {
    const text = textOf(buildTurnaroundRequest({ reference: PNG_INPUT, layoutGuide: MASK_INPUT, prompt: '  Keep the red scarf  ' }));
    expect(text.startsWith('Keep the red scarf\n')).toBe(true);
    const reordered = ['S', 'SE', 'E', 'NE', 'N', 'NW', 'W', 'SW'];
    expect(textOf(buildTurnaroundRequest({ reference: PNG_INPUT, layoutGuide: MASK_INPUT, directions: reordered }))).toContain('1. S ');
    expect(() => buildTurnaroundRequest({ reference: PNG_INPUT, layoutGuide: MASK_INPUT, directions: ['N', 'E', 'S', 'W'] })).toThrow(RangeError);
    expect(() =>
      buildTurnaroundRequest({ reference: PNG_INPUT, layoutGuide: MASK_INPUT, directions: ['N', 'N', 'E', 'SE', 'S', 'SW', 'W', 'NW'] }),
    ).toThrow(RangeError);
  });
});

describe('buildTileMaterialRequest', () => {
  it('asks for one 1K square opaque PNG with no reference images', () => {
    const request = buildTileMaterialRequest({ prompt: 'mossy cobblestone' });
    expect(request).toMatchObject({ operation: 'tile', imageSize: '1K', referenceCount: 0 });
    expect(request.body).toMatchObject({
      model: 'gemini-nano-banana-3',
      store: false,
      generation_config: { thinking_level: 'medium' },
      response_format: {
        type: 'image',
        background: 'opaque',
        mime_type: 'image/png',
        aspect_ratio: '1:1',
        image_size: '1K',
      },
    });
    expect(request.body.input).toHaveLength(1);
    expect(request.body.input[0]!.type).toBe('text');
    expect(textOf(request)).toContain('mossy cobblestone');
  });

  it('spells out the seamlessness, edge-wrap and flat-lighting rules the seam metric measures', () => {
    const text = textOf(buildTileMaterialRequest({ prompt: 'wet slate' }));
    expect(text).toMatch(/seamless/i);
    expect(text).toMatch(/tileable/i);
    expect(text).toMatch(/wraps.*in every direction/i);
    expect(text).toMatch(/left edge.*right edge/i);
    expect(text).toMatch(/top edge.*bottom edge/i);
    expect(text).toMatch(/no visible seam/i);
    expect(text).toMatch(/edge to edge/i);
    expect(text).toMatch(/flat, even lighting/i);
    expect(text).toMatch(/no vignette/i);
    expect(text).toMatch(/no cast shadows, no border, no frame, no text, no watermark/i);
  });

  it('never sends a revision header field or backdrop words', () => {
    const request = buildTileMaterialRequest({ prompt: 'wet slate' });
    expect(JSON.stringify(request.body).toLowerCase()).not.toContain('api-revision');
    expect(textOf(request)).not.toMatch(BACKDROP_WORDS);
  });
});
