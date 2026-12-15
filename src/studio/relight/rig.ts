import { CINEMA_RIGS, kelvinToRgb, rgbToHex, type CinemaRigId, type Vec3 } from '../../rigs.js';

export type { CinemaRigId, Vec3 } from '../../rigs.js';

export const RIG_IDS = ['xmas', 'moonlit', 'noir', 'cyber', 'golden', 'studio'] as const satisfies readonly CinemaRigId[];

/** Rig X/Y use four world units per normalized unit; Z is lifted in front of the sprite plane. */
export const PREVIEW_POSITION_SCALE = 4;
export const PREVIEW_LIGHT_Z_BASE = 2;

export interface PreviewLight {
  name: string;
  role: string;
  color: string;
  resolvedColor: string;
  intensity: number;
  range: number;
  posNorm: Vec3;
  position: Vec3;
}

export interface PreviewLighting {
  preset: CinemaRigId;
  ambient: number;
  lights: PreviewLight[];
}

export function previewPosition(posNorm: readonly [number, number, number]): Vec3 {
  return [
    posNorm[0] * PREVIEW_POSITION_SCALE,
    posNorm[1] * PREVIEW_POSITION_SCALE,
    PREVIEW_LIGHT_Z_BASE + posNorm[2] * PREVIEW_POSITION_SCALE,
  ];
}

export function lightingForRig(id: CinemaRigId): PreviewLighting {
  const rig = CINEMA_RIGS[id];
  return {
    preset: id,
    ambient: rig.ambient,
    lights: rig.lights.map((light) => ({
      name: light.name,
      role: light.role,
      color: light.color,
      resolvedColor: light.useKelvin ? rgbToHex(kelvinToRgb(light.kelvin)) : light.color,
      intensity: light.intensity,
      range: light.range,
      posNorm: [...light.posNorm],
      position: previewPosition(light.posNorm),
    })),
  };
}

export function movePreviewLight(lighting: PreviewLighting, index: number, position: Vec3): PreviewLighting {
  if (!lighting.lights[index]) throw new RangeError(`No preview light at index ${index}.`);
  return {
    ...lighting,
    lights: lighting.lights.map((light, lightIndex) =>
      lightIndex === index
        ? {
            ...light,
            position: [...position],
            posNorm: [
              position[0] / PREVIEW_POSITION_SCALE,
              position[1] / PREVIEW_POSITION_SCALE,
              (position[2] - PREVIEW_LIGHT_Z_BASE) / PREVIEW_POSITION_SCALE,
            ],
          }
        : light,
    ),
  };
}
