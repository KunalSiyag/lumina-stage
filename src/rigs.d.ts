export type CinemaRigId = 'xmas' | 'moonlit' | 'noir' | 'cyber' | 'golden' | 'studio';
export type Vec3 = [number, number, number];
export interface CinemaRigLight {
  name: string;
  role: string;
  color: string;
  kelvin: number;
  useKelvin: boolean;
  intensity: number;
  range: number;
  gobo: number;
  goboScale: number;
  posNorm: Vec3;
  aimNorm: Vec3;
}
export interface CinemaRig {
  id: CinemaRigId;
  name: string;
  tag: string;
  ambient: number;
  exposure: number;
  lights: CinemaRigLight[];
}
export const CINEMA_RIGS: Record<CinemaRigId, CinemaRig>;
export function kelvinToRgb(kelvin: number): Vec3;
export function rgbToHex(rgb: Vec3): string;
export function hexToRgb(hex: string): Vec3;
