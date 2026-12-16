import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseStageSets, STAGE_SETS_URL, stageSetUrl, type StageSetEntry } from '../../../../src/studio/parallax/stageSets';

const setsDir = path.resolve(__dirname, '../../../../public/sets');
const real: unknown = JSON.parse(fs.readFileSync(path.join(setsDir, 'manifest.json'), 'utf8'));

const EXPECTED_IDS = ['alpine-chalet', 'venetian-palazzo', 'noir-detective', 'cyber-foundry', 'kyoto-pavilion'] as const;

describe('parseStageSets', () => {
  it('reads the five shipped stage scenes in manifest order with their depth scales', () => {
    const sets = parseStageSets(real);
    expect(sets.map((set) => set.id)).toEqual([...EXPECTED_IDS]);
    const alpine = sets[0] as StageSetEntry;
    expect(alpine).toMatchObject({
      id: 'alpine-chalet',
      name: 'Alpine Chalet',
      depthMode: 'rgb24',
      colorFile: 'color.jpg',
      depthFile: 'depth.png',
      zMin: 1.8,
      zMax: 11.5,
      width: 1280,
      height: 720,
    });
    for (const set of sets) {
      expect(set.zMax).toBeGreaterThan(set.zMin);
      expect(set.width).toBe(1280);
      expect(set.height).toBe(720);
    }
  });

  it('rejects malformed stage manifests with a readable error', () => {
    const bad = structuredClone(real) as { sets: Record<string, unknown>[] };
    delete bad.sets[0]!.zMin;
    expect(() => parseStageSets(bad)).toThrow(/alpine-chalet\.zMin/);

    const mode = structuredClone(real) as { sets: Record<string, unknown>[] };
    mode.sets[1]!.depthMode = 'hsv';
    expect(() => parseStageSets(mode)).toThrow(/depthMode/);

    const files = structuredClone(real) as { sets: { files: Record<string, unknown> }[] };
    delete files.sets[2]!.files.depth;
    expect(() => parseStageSets(files)).toThrow(/files\.depth/);

    expect(() => parseStageSets({ sets: [] })).toThrow(/at least one/);
  });
});

describe('stageSetUrl', () => {
  it('builds document-relative URLs for the colour and depth files', () => {
    const sets = parseStageSets(real);
    const alpine = sets[0]!;
    expect(stageSetUrl(alpine, 'color')).toBe('sets/alpine-chalet/color.jpg');
    expect(stageSetUrl(alpine, 'depth')).toBe('sets/alpine-chalet/depth.png');
    for (const url of [stageSetUrl(alpine, 'color'), stageSetUrl(alpine, 'depth')]) {
      expect(url.startsWith('/')).toBe(false);
      expect(fs.existsSync(path.join(setsDir, url.slice('sets/'.length)))).toBe(true);
    }
  });
});

describe('STAGE_SETS_URL', () => {
  it('is the relative manifest URL the stage itself uses', () => {
    expect(STAGE_SETS_URL).toBe('sets/manifest.json');
    expect(STAGE_SETS_URL.startsWith('/')).toBe(false);
  });
});
