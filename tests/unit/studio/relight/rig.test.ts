import { describe, expect, it } from 'vitest';
import { CINEMA_RIGS, kelvinToRgb, rgbToHex } from '../../../../src/rigs.js';
import {
  PREVIEW_LIGHT_Z_BASE,
  PREVIEW_POSITION_SCALE,
  RIG_IDS,
  lightingForRig,
  movePreviewLight,
} from '../../../../src/studio/relight/rig';

describe('relight cinema rigs', () => {
  it('contains exactly the six contract presets in order', () => {
    expect(RIG_IDS).toEqual(['xmas', 'moonlit', 'noir', 'cyber', 'golden', 'studio']);
  });

  it.each(RIG_IDS)('maps every %s light without dropping or retaining lights', (id) => {
    const rig = CINEMA_RIGS[id];
    const actual = lightingForRig(id);
    expect(actual.preset).toBe(id);
    expect(actual.ambient).toBe(rig.ambient);
    expect(actual.lights).toHaveLength(rig.lights.length);
    expect(actual.lights.map((light) => light.name)).toEqual(rig.lights.map((light) => light.name));
    actual.lights.forEach((light, index) => {
      const source = rig.lights[index]!;
      expect(light.color).toBe(source.color);
      expect(light.resolvedColor).toBe(source.useKelvin ? rgbToHex(kelvinToRgb(source.kelvin)) : source.color);
      expect(light.intensity).toBe(source.intensity);
      expect(light.posNorm).toEqual(source.posNorm);
      expect(light.position).toEqual([
        source.posNorm[0] * PREVIEW_POSITION_SCALE,
        source.posNorm[1] * PREVIEW_POSITION_SCALE,
        PREVIEW_LIGHT_Z_BASE + source.posNorm[2] * PREVIEW_POSITION_SCALE,
      ]);
    });
  });

  it('replaces the previous preset and reproduces state on repeated application', () => {
    const noir = lightingForRig('noir');
    const golden = lightingForRig('golden');
    expect(golden.lights).toHaveLength(2);
    expect(golden.lights.some((light) => light.name === 'Hallway Edge Rim')).toBe(false);
    expect(lightingForRig('golden')).toEqual(golden);
    expect(noir).not.toEqual(golden);
  });

  it('moves only the selected light and keeps its normalized coordinates in sync', () => {
    const original = lightingForRig('golden');
    const moved = movePreviewLight(original, 0, [2.4, -0.8, 3.2]);
    expect(original.lights[0]!.position).not.toEqual([2.4, -0.8, 3.2]);
    expect(moved.lights[1]).toEqual(original.lights[1]);
    expect(moved.lights[0]!.position).toEqual([2.4, -0.8, 3.2]);
    expect(moved.lights[0]!.posNorm[0]).toBeCloseTo(0.6, 12);
    expect(moved.lights[0]!.posNorm[1]).toBeCloseTo(-0.2, 12);
    expect(moved.lights[0]!.posNorm[2]).toBeCloseTo(0.3, 12);
  });
});
