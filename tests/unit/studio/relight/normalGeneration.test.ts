import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { encodePng } from '../../../../src/shared/export/png';
import { buildNormalMapRequest } from '../../../../src/shared/gemini/requests';
import { decodeImage } from '../../../../src/shared/image/decode';
import { rgbaHash } from '../../../../src/shared/image/hash';
import { resizeRgba } from '../../../../src/shared/image/resize';
import { createImage, type RgbaImage } from '../../../../src/shared/image/rgba';
import { convertNanoBananaNormal, decodeNormalChannel } from '../../../../src/shared/pipeline/normals';
import { assembleNormalRequest, ingestGeneratedNormal } from '../../../../src/studio/relight/normalGeneration';
import { convertPaintedNormal } from '../../../../src/studio/relight/normalMaps';
import { inProcessPipelineClient } from '../../../fixtures/pipeline-worker';

const demoDir = path.resolve(__dirname, '../../../../public/demo');
const clients: ReturnType<typeof inProcessPipelineClient>[] = [];

function client() {
  const created = inProcessPipelineClient();
  clients.push(created);
  return created;
}

afterEach(() => {
  for (const created of clients.splice(0)) created.terminate();
});

async function demo(file: string): Promise<RgbaImage> {
  return decodeImage(new Uint8Array(fs.readFileSync(path.join(demoDir, file))));
}

function imageOf(request: Awaited<ReturnType<typeof assembleNormalRequest>>['request']) {
  const item = request.body.input.find((entry) => entry.type === 'image');
  if (item?.type !== 'image') throw new Error('The request carries no image');
  return item;
}

function textOf(request: ReturnType<typeof buildNormalMapRequest>): string {
  const item = request.body.input.find((entry) => entry.type === 'text');
  return item?.type === 'text' ? item.text : '';
}

describe('assembleNormalRequest', () => {
  it('sends the selected anchor byte for byte at 1K and summarizes what goes out', async () => {
    const anchor = await demo('fox-anchor.png');
    const { request, summary } = await assembleNormalRequest(
      { key: 'anchor-asset', label: 'Fox · anchor', kind: 'anchor', image: anchor },
      client(),
    );

    expect(request).toMatchObject({ operation: 'normal', imageSize: '1K', referenceCount: 1 });
    const sent = imageOf(request);
    expect(sent.mime_type).toBe('image/png');
    const decoded = await decodeImage(new Uint8Array(Buffer.from(sent.data, 'base64')));
    expect(await rgbaHash(decoded)).toBe(await rgbaHash(anchor));
    expect(summary).toEqual({
      operation: 'normal',
      spriteKey: 'anchor-asset',
      label: 'Fox · anchor',
      kind: 'anchor',
      sourceWidth: 702,
      sourceHeight: 768,
      sourceHash: await rgbaHash(anchor),
      imageSize: '1K',
      aspectRatio: null,
      background: 'opaque',
      mimeType: 'image/png',
      thinkingLevel: 'high',
      referenceCount: 1,
      estimatedCostUsd: 0.0353,
    });
  });

  it('uses 2K and the multi-frame wording for a selected strip', async () => {
    const strip = createImage(64, 16);
    strip.data.fill(200);
    const { request, summary } = await assembleNormalRequest(
      { key: 'strip-walk', label: 'Walk · strip', kind: 'strip', image: strip },
      client(),
    );
    expect(request).toMatchObject({ operation: 'normal', imageSize: '2K', referenceCount: 1 });
    expect(textOf(request)).toMatch(/each frame/i);
    expect(summary).toMatchObject({ spriteKey: 'strip-walk', kind: 'strip', imageSize: '2K', estimatedCostUsd: 0.0521 });
    const decoded = await decodeImage(new Uint8Array(Buffer.from(imageOf(request).data, 'base64')));
    expect(await rgbaHash(decoded)).toBe(await rgbaHash(strip));
  });
});

describe('ingestGeneratedNormal with a local image', () => {
  it('decodes a returned map of another size and converts it to the source size under the source alpha', async () => {
    const anchor = await demo('fox-anchor.png');
    const painted = resizeRgba(await demo('fox-normal.png'), 512, 560);
    const returned = { mimeType: 'image/png', data: Buffer.from(encodePng(painted)).toString('base64') };
    const worker = client();

    const ingested = await ingestGeneratedNormal(worker, returned);
    expect(ingested.image).toMatchObject({ width: 512, height: 560 });
    expect(ingested.hash).toBe(await rgbaHash(painted));

    const direct = await convertPaintedNormal(worker, ingested.image, anchor, false);
    const flipped = await convertPaintedNormal(worker, ingested.image, anchor, true);
    expect(direct.image).toMatchObject({ width: 702, height: 768 });
    const expected = convertNanoBananaNormal(resizeRgba(painted, 702, 768), anchor);
    expect(direct.hash).toBe(await rgbaHash(expected));

    let alphaMismatches = 0;
    let greenMismatches = 0;
    let otherMismatches = 0;
    for (let i = 0; i < anchor.data.length; i += 4) {
      if (direct.image.data[i + 3] !== anchor.data[i + 3]) alphaMismatches += 1;
      if (flipped.image.data[i + 1] !== 255 - direct.image.data[i + 1]!) greenMismatches += 1;
      if (
        flipped.image.data[i] !== direct.image.data[i] ||
        flipped.image.data[i + 2] !== direct.image.data[i + 2] ||
        flipped.image.data[i + 3] !== direct.image.data[i + 3]
      ) {
        otherMismatches += 1;
      }
    }
    expect({ alphaMismatches, greenMismatches, otherMismatches }).toEqual({
      alphaMismatches: 0,
      greenMismatches: 0,
      otherMismatches: 0,
    });
  });

  it('rejects a returned payload that is not a readable image', async () => {
    await expect(
      ingestGeneratedNormal(client(), { mimeType: 'image/png', data: Buffer.from('not a png').toString('base64') }),
    ).rejects.toThrow();
  });
});

describe('prompt and converter agree', () => {
  it('turns every colour the prompt names into a normal facing the stated way', () => {
    const text = textOf(buildNormalMapRequest({ source: { mimeType: 'image/png', data: 'AAAA' } }));
    const named = [...text.matchAll(/facing (the viewer|left|right|up|down) is \((\d+), (\d+), (\d+)\)/g)].map(
      (match) => ({ facing: match[1]!, rgb: [Number(match[2]), Number(match[3]), Number(match[4])] }),
    );
    expect(named.map((entry) => entry.facing).sort()).toEqual(['down', 'left', 'right', 'the viewer', 'up']);

    const sprite = createImage(1, 1);
    sprite.data.set([255, 255, 255, 255]);
    for (const { facing, rgb } of named) {
      const raw = createImage(1, 1);
      raw.data.set([rgb[0]!, rgb[1]!, rgb[2]!, 255]);
      const out = convertNanoBananaNormal(raw, sprite).data;
      const [x, y, z] = [decodeNormalChannel(out[0]!), decodeNormalChannel(out[1]!), decodeNormalChannel(out[2]!)];
      const expected = {
        'the viewer': [0, 0, 1],
        left: [-1, 0, 0],
        right: [1, 0, 0],
        up: [0, 1, 0],
        down: [0, -1, 0],
      }[facing]!;
      expect([x, y, z].map((value, i) => Math.abs(value - expected[i]!) < 0.02)).toEqual([true, true, true]);
    }
  });
});
