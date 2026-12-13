import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  assetsForConsumer,
  manifestConsumers,
  parseManifest,
  sampleUrl,
} from '../../../../src/studio/samples/manifest';

const demoDir = path.resolve(__dirname, '../../../../public/demo');
const real: unknown = JSON.parse(fs.readFileSync(path.join(demoDir, 'manifest.json'), 'utf8'));

describe('parseManifest', () => {
  it('reads the committed demo manifest', () => {
    const manifest = parseManifest(real);
    expect(manifest.assets).toHaveLength(10);
    expect(manifest.provenance.origin).toBe('orchestrator-generated original art');
    expect(manifest.provenance.thirdPartyIP).toBe(false);
    const turnaround = manifest.assets.find((asset) => asset.id === 'fox-turnaround');
    expect(turnaround?.directions).toEqual(['S', 'SE', 'E', 'NE', 'N', 'NW', 'W', 'SW']);
  });

  it('points every asset at a file that exists next to the manifest', () => {
    for (const asset of parseManifest(real).assets) {
      expect(fs.statSync(path.join(demoDir, asset.file)).size).toBeGreaterThan(0);
    }
  });

  it('covers the seven named consumers', () => {
    const manifest = parseManifest(real);
    for (const consumer of ['sprites', 'relight', 'arena', 'tiles', 'parallax', 'turnaround', 'photo']) {
      expect(assetsForConsumer(manifest, consumer).length).toBeGreaterThan(0);
    }
    expect(manifestConsumers(manifest)).toContain('pixel');
  });

  it('rejects malformed manifests with a readable error', () => {
    expect(() => parseManifest(null)).toThrow(/root must be an object/);
    expect(() => parseManifest({ name: 'x', note: 'y', provenance: {}, assets: [] })).toThrow(/provenance/);
    const bad = structuredClone(real) as { assets: Record<string, unknown>[] };
    delete bad.assets[0]?.width;
    expect(() => parseManifest(bad)).toThrow(/assets\[0\]\.width/);
  });
});

describe('sampleUrl', () => {
  it('is relative to the document', () => {
    expect(sampleUrl('fox-anchor.png')).toBe('demo/fox-anchor.png');
    expect(sampleUrl('fox-anchor.png').startsWith('/')).toBe(false);
  });
});
