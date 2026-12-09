// Curated Cinema Lighting Rigs, Kelvin blackbody physics, Gobos, Film LUTs & Prime Lenses.

export const GOBO_NAMES = [
  'None',
  'Venetian Blinds',
  'Window Mullions',
  'Pine Canopy',
  'Circular Snoot',
  'Studio Grid',
];

export const LUT_NAMES = [
  'ACES Filmic',
  'Kodak 2383',
  'Teal & Orange',
  'Noir Silver B&W',
  'Nordic Winter',
];

export const PRIME_LENSES = [
  { id: '24', label: '24mm', fov: 52, dofMul: 0.55 },
  { id: '35', label: '35mm', fov: 39, dofMul: 0.85 },
  { id: '50', label: '50mm', fov: 29, dofMul: 1.25 },
  { id: '85', label: '85mm', fov: 20, dofMul: 1.85 },
];

// Tanner Helland blackbody approximation: Kelvin (1600..12000) -> [r, g, b] in 0..1
export function kelvinToRgb(kelvin) {
  const t = Math.max(1600, Math.min(12000, kelvin)) / 100;
  let r, g, b;
  if (t <= 66) {
    r = 255;
    g = 99.4708025861 * Math.log(t) - 161.1195681661;
    b = t <= 19 ? 0 : 138.5177312231 * Math.log(t - 10) - 305.0447927307;
  } else {
    r = 329.698727446 * Math.pow(t - 60, -0.1332047592);
    g = 288.1221695283 * Math.pow(t - 60, -0.0755148492);
    b = 255;
  }
  return [
    Math.max(0, Math.min(255, r)) / 255,
    Math.max(0, Math.min(255, g)) / 255,
    Math.max(0, Math.min(255, b)) / 255,
  ];
}

export function rgbToHex([r, g, b]) {
  const h = (v) => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, '0');
  return `#${h(r)}${h(g)}${h(b)}`;
}

export function hexToRgb(hex) {
  const clean = hex.replace('#', '');
  const n = parseInt(clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean, 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

// Light positions are normalized relative to scene center & scale:
// posNorm: [xOffset, yOffset, zOffset] in units of sceneScale relative to camera-space scene anchor
export const CINEMA_RIGS = {
  xmas: {
    id: 'xmas',
    name: 'Xmas Hearth',
    tag: 'Holiday Warm/Cool',
    ambient: 0.11,
    plateBlend: 0.18,
    lut: 1, // Kodak 2383
    exposure: 1.16,
    bloom: 0.48,
    anamorphic: 0.26,
    volumetric: 0.34,
    filmGrain: 0.08,
    rtAo: 0.72,
    rtGi: 0.85,
    rtRefl: 0.88,
    softShadow: 0.62,
    lights: [
      { name: 'Hearth Key', role: 'KEY', color: '#ff8a2e', kelvin: 2200, useKelvin: true, intensity: 3.35, range: 1.25, gobo: 0, goboScale: 1.0, posNorm: [-0.44, -0.08, 0.22], aimNorm: [0.18, -0.08, -0.05] },
      { name: 'Nordic Window', role: 'RIM', color: '#6cb2ff', kelvin: 9200, useKelvin: true, intensity: 2.0, range: 1.40, gobo: 2, goboScale: 1.15, posNorm: [0.02, 0.24, -0.18], aimNorm: [0.0, -0.16, 0.30] },
      { name: 'Tree Sparkle', role: 'FILL', color: '#ffd27d', kelvin: 3000, useKelvin: true, intensity: 1.55, range: 1.05, gobo: 3, goboScale: 1.25, posNorm: [0.32, 0.16, 0.18], aimNorm: [0.06, -0.10, -0.12] },
    ],
  },
  moonlit: {
    id: 'moonlit',
    name: 'Moonlit Gallery',
    tag: 'Sculptural Teal/Gold',
    ambient: 0.12,
    plateBlend: 0.16,
    lut: 2, // Teal & Orange
    exposure: 1.16,
    bloom: 0.44,
    anamorphic: 0.34,
    volumetric: 0.46,
    filmGrain: 0.08,
    rtAo: 0.72,
    rtGi: 0.78,
    rtRefl: 0.96,
    softShadow: 0.54,
    lights: [
      { name: 'Amber Gallery Key', role: 'KEY', color: '#ffaa4a', kelvin: 3000, useKelvin: true, intensity: 3.2, range: 1.45, gobo: 5, goboScale: 1.1, posNorm: [-0.44, 0.36, 0.24], aimNorm: [0.08, -0.08, -0.10] },
      { name: 'Glacial Cyan Rim', role: 'RIM', color: '#2de2ff', kelvin: 9200, useKelvin: false, intensity: 2.6, range: 1.60, gobo: 0, goboScale: 1.0, posNorm: [0.46, 0.26, -0.25], aimNorm: [-0.08, -0.06, 0.05] },
      { name: 'Plinth Snoot', role: 'PRACTICAL', color: '#ffe4b5', kelvin: 4000, useKelvin: true, intensity: 1.75, range: 1.05, gobo: 4, goboScale: 1.25, posNorm: [0.02, 0.44, 0.18], aimNorm: [0.0, -0.04, -0.06] },
    ],
  },
  noir: {
    id: 'noir',
    name: 'Noir Blinds',
    tag: '1948 Slatted Shadow',
    ambient: 0.22,
    plateBlend: 0.26,
    lut: 3, // Noir B&W Silver
    exposure: 1.32,
    bloom: 0.34,
    anamorphic: 0.18,
    volumetric: 0.48,
    filmGrain: 0.16,
    rtAo: 0.78,
    rtGi: 0.56,
    rtRefl: 0.80,
    softShadow: 0.35,
    lights: [
      { name: 'Blinds Moon Key', role: 'KEY', color: '#cfe4ff', kelvin: 6800, useKelvin: true, intensity: 3.8, range: 1.65, gobo: 1, goboScale: 1.35, posNorm: [0.36, 0.30, 0.26], aimNorm: [-0.14, -0.12, -0.18] },
      { name: 'Banker Desk Glow', role: 'PRACTICAL', color: '#42e88a', kelvin: 3200, useKelvin: false, intensity: 1.9, range: 0.90, gobo: 4, goboScale: 1.1, posNorm: [-0.20, 0.06, 0.14], aimNorm: [-0.04, -0.22, 0.0] },
      { name: 'Hallway Edge Rim', role: 'RIM', color: '#ffb870', kelvin: 2800, useKelvin: true, intensity: 1.0, range: 1.20, gobo: 0, goboScale: 1.0, posNorm: [-0.52, 0.24, -0.22], aimNorm: [0.10, -0.05, 0.05] },
    ],
  },
  cyber: {
    id: 'cyber',
    name: 'Cyber Neon',
    tag: 'Magenta / Cyan Stage',
    ambient: 0.09,
    plateBlend: 0.14,
    lut: 0, // ACES Filmic
    exposure: 1.18,
    bloom: 0.56,
    anamorphic: 0.64,
    volumetric: 0.54,
    filmGrain: 0.12,
    rtAo: 0.70,
    rtGi: 0.86,
    rtRefl: 0.94,
    softShadow: 0.48,
    lights: [
      { name: 'Magenta Key', role: 'KEY', color: '#ff2b8a', kelvin: 5000, useKelvin: false, intensity: 3.3, range: 1.40, gobo: 4, goboScale: 0.95, posNorm: [-0.46, 0.20, 0.26], aimNorm: [0.06, -0.04, -0.05] },
      { name: 'Electric Cyan Rim', role: 'RIM', color: '#00e5ff', kelvin: 9000, useKelvin: false, intensity: 3.3, range: 1.45, gobo: 5, goboScale: 1.15, posNorm: [0.48, 0.24, 0.12], aimNorm: [-0.06, -0.04, -0.04] },
      { name: 'Copper Top Hair', role: 'FILL', color: '#ff962e', kelvin: 2600, useKelvin: false, intensity: 1.9, range: 1.15, gobo: 0, goboScale: 1.0, posNorm: [0.0, 0.46, 0.10], aimNorm: [0.0, -0.10, -0.05] },
    ],
  },
  golden: {
    id: 'golden',
    name: 'Golden Hour',
    tag: 'Low Warm Sun',
    ambient: 0.18,
    plateBlend: 0.26,
    lut: 1, // Kodak 2383
    exposure: 1.12,
    bloom: 0.46,
    anamorphic: 0.36,
    volumetric: 0.52,
    filmGrain: 0.09,
    rtAo: 0.64,
    rtGi: 0.82,
    rtRefl: 0.82,
    softShadow: 0.66,
    lights: [
      { name: 'Low Golden Sun', role: 'KEY', color: '#ff9c38', kelvin: 2700, useKelvin: true, intensity: 3.3, range: 1.65, gobo: 3, goboScale: 1.2, posNorm: [-0.54, 0.28, 0.30], aimNorm: [0.16, -0.10, -0.12] },
      { name: 'Twilight Sky Fill', role: 'FILL', color: '#8cc0ff', kelvin: 7500, useKelvin: true, intensity: 1.35, range: 1.60, gobo: 0, goboScale: 1.0, posNorm: [0.44, 0.38, 0.20], aimNorm: [-0.10, -0.08, -0.08] },
    ],
  },
  studio: {
    id: 'studio',
    name: 'High-Key Studio',
    tag: 'Commercial 5600K',
    ambient: 0.28,
    plateBlend: 0.40,
    lut: 0, // ACES Filmic
    exposure: 1.05,
    bloom: 0.26,
    anamorphic: 0.10,
    volumetric: 0.18,
    filmGrain: 0.04,
    rtAo: 0.58,
    rtGi: 0.68,
    rtRefl: 0.72,
    softShadow: 0.72,
    lights: [
      { name: 'Softbox Key 5600K', role: 'KEY', color: '#fff8ef', kelvin: 5600, useKelvin: true, intensity: 2.35, range: 1.65, gobo: 0, goboScale: 1.0, posNorm: [-0.38, 0.36, 0.38], aimNorm: [0.06, -0.05, -0.10] },
      { name: 'Fill Bounce 6200K', role: 'FILL', color: '#eef4ff', kelvin: 6200, useKelvin: true, intensity: 1.45, range: 1.65, gobo: 0, goboScale: 1.0, posNorm: [0.42, 0.22, 0.36], aimNorm: [-0.08, -0.04, -0.08] },
      { name: 'Back Kicker 4800K', role: 'RIM', color: '#ffebd6', kelvin: 4800, useKelvin: true, intensity: 1.55, range: 1.40, gobo: 0, goboScale: 1.0, posNorm: [0.04, 0.44, -0.20], aimNorm: [0.0, -0.08, 0.04] },
    ],
  },
};
