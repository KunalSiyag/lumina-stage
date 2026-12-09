import './style.css';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import {
  CINEMA_RIGS,
  GOBO_NAMES,
  LUT_NAMES,
  PRIME_LENSES,
  kelvinToRgb,
  rgbToHex,
  hexToRgb,
} from './rigs.js';
import { loadImage, buildStageFromMaps, exportStageGLB } from './setLoader.js';
import { CINEMA_VERTEX_SHADER, CINEMA_FRAGMENT_SHADER } from './cinemaShader.js';
import { createCinemaPost } from './cinemaPost.js';
import { checkGeminiProxy, generateCinemaSet } from './gemini.js';

const $ = (id) => document.getElementById(id);
const MAX_LIGHTS = 6;

const GEL_PRESETS = [
  '#ff8a2e', '#ffd27d', '#fff4e4', '#78b8ff',
  '#00e5ff', '#ff2b8a', '#42e88a', '#a855f7',
];

// ---- Application State ----
const state = {
  sets: [],
  currentSetId: null,
  currentSetMeta: null,
  currentRigId: 'xmas',
  viewMode: 0, // 0:Beauty, 1:Clay, 2:Depth, 3:Normals, 4:Roughness
  splitOn: false,
  splitX: 0.5,
  scopeOn: false,
  showGizmos: true,
  cleanHud: false,
  inspectorOpen: true,
  pickFocusMode: false,
  parallaxSway: true,

  // Ray tracing & stage lighting
  rtEnabled: true,
  rtQuality: 2, // 0:Fast, 1:Studio, 2:Cinema
  rtAo: 0.68,
  rtGi: 0.80,
  rtRefl: 0.85,
  roughBias: 0.0,
  softShadow: 0.62,
  volumetric: 0.50,
  ambient: 0.14,
  plateBlend: 0.22,

  // Grade & camera optics
  lensId: '35',
  targetFov: 39,
  aperture: 0.22,
  focusDist: 4.5,
  targetFocusDist: 4.5,
  lut: 1,
  exposure: 1.14,
  bloom: 0.52,
  anamorphic: 0.28,
  grain: 0.10,
  vignette: 0.24,

  // Dynamic studio lights (array of light objects)
  lights: [],
  selectedLightIdx: 0,

  // Keyframe dolly director
  keyframes: [],
  playingDolly: false,
  dollyElapsed: 0,
  dollyDuration: 6.5,
  dollyPath: null,

  // Gemini proxy info
  geminiProxy: { proxy: false, hasServerKey: false },
};

// ---- WebGL2 Renderer, Scenes, Cameras, Controls ----
const canvas = $('stage-canvas');
const renderer = new THREE.WebGLRenderer({
  canvas,
  antialias: false,
  powerPreference: 'high-performance',
  preserveDrawingBuffer: true,
});
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.setSize(window.innerWidth, window.innerHeight, false);
renderer.setClearColor(0x06080b, 1);
renderer.autoClear = false;

const stageScene = new THREE.Scene();
const gizmoScene = new THREE.Scene();

const camera = new THREE.PerspectiveCamera(39, window.innerWidth / window.innerHeight, 0.08, 120);
camera.position.set(0, 0, 0.01);

const orbit = new OrbitControls(camera, canvas);
orbit.enableDamping = true;
orbit.dampingFactor = 0.075;
orbit.rotateSpeed = 0.52;
orbit.panSpeed = 0.55;
orbit.zoomSpeed = 0.72;
orbit.target.set(0, 0, -4.5);

const transformControls = new TransformControls(camera, canvas);
transformControls.setMode('translate');
transformControls.setSize(0.72);
transformControls.addEventListener('dragging-changed', (e) => {
  orbit.enabled = !e.value;
});
transformControls.addEventListener('objectChange', () => {
  const idx = state.selectedLightIdx;
  const light = state.lights[idx];
  if (!light || !light.anchor) return;
  light.pos.copy(light.anchor.position);
  updateLightGizmoVisual(light);
});
gizmoScene.add(transformControls.getHelper());

const post = createCinemaPost(
  renderer,
  Math.max(2, Math.floor(window.innerWidth * renderer.getPixelRatio())),
  Math.max(2, Math.floor(window.innerHeight * renderer.getPixelRatio()))
);

let stageMesh = null;
let stageMaterial = null;
let bgStageMesh = null;
let bgStageMaterial = null;
let dustPoints = null;
let dustMaterial = null;
let currentStage = null;
const raycaster = new THREE.Raycaster();
const keysHeld = new Set();
let swayUserInteracting = false;
let swayPhase = 0;
orbit.addEventListener('start', () => {
  swayUserInteracting = true;
  if (state.parallaxSway) { state.parallaxSway = false; $('btn-sway')?.classList.remove('active'); }
});
orbit.addEventListener('end', () => { swayUserInteracting = false; });

// ---- Helper: Vector <-> Yaw/Pitch (degrees) ----
function dirToYawPitch(v) {
  const n = v.clone().normalize();
  const yaw = Math.round(THREE.MathUtils.radToDeg(Math.atan2(n.x, -n.z)));
  const pitch = Math.round(THREE.MathUtils.radToDeg(Math.asin(THREE.MathUtils.clamp(n.y, -1, 1))));
  return { yaw, pitch };
}

function yawPitchToDir(yawDeg, pitchDeg) {
  const yaw = THREE.MathUtils.degToRad(yawDeg);
  const pitch = THREE.MathUtils.degToRad(pitchDeg);
  const cp = Math.cos(pitch);
  return new THREE.Vector3(Math.sin(yaw) * cp, Math.sin(pitch), -Math.cos(yaw) * cp).normalize();
}

function apertureToFStop(a) {
  // 0 -> f/16, 1 -> f/1.2 logarithmic cinema scale
  const f = 16 * Math.pow(1.2 / 16, Math.max(0, Math.min(1, a)));
  return f >= 10 ? `f/${Math.round(f)}` : `f/${f.toFixed(1)}`;
}

// ---- Toast & Loader ----
let toastTimer = null;
function showToast(msg, ms = 2400) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), ms);
}

function setLoading(on, msg = 'Loading cinema set…') {
  $('loader-text').textContent = msg;
  $('stage-loader').classList.toggle('hidden', !on);
}

// ---- Studio Light Gizmo Meshes (in gizmoScene) ----
const fixtureGeo = new THREE.OctahedronGeometry(0.11, 1);
const ringGeo = new THREE.RingGeometry(0.15, 0.18, 24);

function clearLightGizmos() {
  transformControls.detach();
  for (const l of state.lights) {
    if (l.anchor) gizmoScene.remove(l.anchor);
    if (l.aimLine) gizmoScene.remove(l.aimLine);
  }
}

function buildLightGizmo(light, idx) {
  const anchor = new THREE.Group();
  anchor.position.copy(light.pos);
  anchor.userData.lightIndex = idx;

  const col = getLightColorHex(light);
  const bulbMat = new THREE.MeshBasicMaterial({ color: col });
  const bulb = new THREE.Mesh(fixtureGeo, bulbMat);
  bulb.userData.lightIndex = idx;
  anchor.add(bulb);

  const ringMat = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    side: THREE.DoubleSide,
    transparent: true,
    opacity: 0.55,
  });
  const ring = new THREE.Mesh(ringGeo, ringMat);
  ring.userData.lightIndex = idx;
  anchor.add(ring);

  const lineGeo = new THREE.BufferGeometry().setFromPoints([
    light.pos.clone(),
    light.pos.clone().addScaledVector(light.aim, 0.9),
  ]);
  const lineMat = new THREE.LineBasicMaterial({
    color: col,
    transparent: true,
    opacity: 0.65,
  });
  const aimLine = new THREE.Line(lineGeo, lineMat);

  gizmoScene.add(anchor);
  gizmoScene.add(aimLine);

  light.anchor = anchor;
  light.bulbMesh = bulb;
  light.ringMesh = ring;
  light.aimLine = aimLine;
}

function updateLightGizmoVisual(light) {
  if (!light.anchor) return;
  const colHex = getLightColorHex(light);
  light.anchor.position.copy(light.pos);
  light.bulbMesh.material.color.set(colHex);
  light.aimLine.material.color.set(colHex);
  const scale = currentStage ? Math.max(0.5, currentStage.bounds.sceneScale * 0.17) : 1.0;
  light.anchor.scale.setScalar(scale);

  const len = currentStage ? currentStage.bounds.sceneScale * 0.24 : 1.1;
  const pts = light.aimLine.geometry.attributes.position;
  pts.setXYZ(0, light.pos.x, light.pos.y, light.pos.z);
  pts.setXYZ(
    1,
    light.pos.x + light.aim.x * len,
    light.pos.y + light.aim.y * len,
    light.pos.z + light.aim.z * len
  );
  pts.needsUpdate = true;
}

function getLightRgb01(light) {
  return light.useKelvin ? kelvinToRgb(light.kelvin) : hexToRgb(light.color);
}

function getLightColorHex(light) {
  return light.useKelvin ? rgbToHex(kelvinToRgb(light.kelvin)) : light.color;
}

function selectLight(idx) {
  if (!state.lights.length) {
    transformControls.detach();
    renderLightList();
    return;
  }
  state.selectedLightIdx = Math.max(0, Math.min(state.lights.length - 1, idx));
  const sel = state.lights[state.selectedLightIdx];
  if (sel?.anchor && state.showGizmos && !state.cleanHud) {
    transformControls.attach(sel.anchor);
  } else {
    transformControls.detach();
  }
  renderLightList();
  syncLightEditorUI();
}

function syncGizmoVisibility() {
  const vis = state.showGizmos && !state.cleanHud;
  gizmoScene.visible = vis;
  if (vis && state.lights[state.selectedLightIdx]?.anchor) {
    transformControls.attach(state.lights[state.selectedLightIdx].anchor);
  } else {
    transformControls.detach();
  }
  $('btn-gizmos').classList.toggle('active', state.showGizmos);
}

// ---- Apply Curated Cinema Lighting Rig ----
function applyRig(rigId, silent = false) {
  const rig = CINEMA_RIGS[rigId];
  if (!rig) return;
  state.currentRigId = rigId;

  const b = currentStage?.bounds || { heroPivot: 4.0, zMed: 5.0, sceneScale: 4.5 };
  const S = b.sceneScale;
  const zC = -(b.heroPivot || Math.min(b.zMed, 4.5));

  clearLightGizmos();
  state.lights = rig.lights.map((cfg, i) => {
    const pos = new THREE.Vector3(
      cfg.posNorm[0] * S,
      cfg.posNorm[1] * S,
      Math.min(-0.35, zC + cfg.posNorm[2] * S)
    );
    const aimTarget = new THREE.Vector3(
      cfg.aimNorm[0] * S,
      cfg.aimNorm[1] * S,
      zC + cfg.aimNorm[2] * S
    );
    const aim = aimTarget.sub(pos).normalize();
    const l = {
      name: cfg.name,
      role: cfg.role || 'KEY',
      color: cfg.color,
      kelvin: cfg.kelvin ?? 4500,
      useKelvin: Boolean(cfg.useKelvin),
      intensity: cfg.intensity,
      range: cfg.range,
      gobo: cfg.gobo ?? 0,
      goboScale: cfg.goboScale ?? 1.0,
      pos,
      aim,
    };
    buildLightGizmo(l, i);
    updateLightGizmoVisual(l);
    return l;
  });

  state.ambient = rig.ambient;
  state.plateBlend = rig.plateBlend;
  state.lut = rig.lut;
  state.exposure = rig.exposure;
  state.bloom = rig.bloom;
  state.anamorphic = rig.anamorphic;
  state.volumetric = rig.volumetric;
  state.grain = rig.filmGrain;
  state.rtAo = rig.rtAo;
  state.rtGi = rig.rtGi;
  state.rtRefl = rig.rtRefl;
  state.softShadow = rig.softShadow;

  selectLight(0);
  syncAllControlsUI();
  updateCameraSlate();
  if (!silent) showToast(`Rig applied: ${rig.name}`);
}

// ---- Build / Replace 2-Layer LDI Stage Mesh, Volumetric 3D Dust & Uniforms ----
function createStageUniforms(stage, isBg = false) {
  const zArr = (n) => Array.from({ length: n }, () => new THREE.Vector3());
  return {
    uColorTex: { value: isBg ? stage.textures.bgColorTex : stage.textures.colorTex },
    uDepthTex: { value: stage.textures.depthTex },
    uNormTex: { value: isBg ? stage.textures.bgNormTex : stage.textures.normTex },
    uRoughTex: { value: isBg ? stage.textures.bgRoughTex : stage.textures.roughTex },
    uMapSize: { value: new THREE.Vector2(stage.dims.w, stage.dims.h) },
    uFocalPx: { value: stage.dims.focalPx },
    uSceneScale: { value: stage.bounds.sceneScale },
    uZMin: { value: stage.bounds.zNear },
    uZMax: { value: stage.bounds.zFar },

    uLightCount: { value: 0 },
    uLightPos: { value: zArr(MAX_LIGHTS) },
    uLightAim: { value: zArr(MAX_LIGHTS) },
    uLightCol: { value: zArr(MAX_LIGHTS) },
    uLightRange: { value: new Float32Array(MAX_LIGHTS) },
    uLightGobo: { value: new Int32Array(MAX_LIGHTS) },
    uLightGoboScale: { value: new Float32Array(MAX_LIGHTS) },

    uAmbient: { value: state.ambient },
    uPlateBlend: { value: state.plateBlend },
    uRtEnabled: { value: 1.0 },
    uRtQuality: { value: state.rtQuality },
    uRtAo: { value: state.rtAo },
    uRtGi: { value: state.rtGi },
    uRtRefl: { value: state.rtRefl },
    uRoughBias: { value: state.roughBias },
    uSoftShadow: { value: state.softShadow },
    uVolumetric: { value: state.volumetric },

    uViewMode: { value: state.viewMode },
    uIsBgLayer: { value: isBg ? 1.0 : 0.0 },
    uSplitOn: { value: 0.0 },
    uSplitX: { value: state.splitX },
    uResolution: { value: new THREE.Vector2(window.innerWidth, window.innerHeight) },
    uTime: { value: 0.0 },
  };
}

// Subtle depth-tested 3D floating cinema dust motes inside the room volume
function createCinemaDust(bounds) {
  const count = 220;
  const pos = new Float32Array(count * 3);
  const seed = new Float32Array(count * 3);
  const zMinD = Math.max(1.2, bounds.zNear * 1.05);
  const zMaxD = Math.min(bounds.zFar * 0.72, 9.5);
  for (let i = 0; i < count; i++) {
    const z = zMinD + Math.random() * Math.max(2.0, zMaxD - zMinD);
    const spreadX = z * 0.65;
    const spreadY = z * 0.38;
    pos[i * 3] = (Math.random() * 2 - 1) * spreadX;
    pos[i * 3 + 1] = (Math.random() * 2 - 1) * spreadY;
    pos[i * 3 + 2] = -z;
    seed[i * 3] = Math.random() * 6.283;
    seed[i * 3 + 1] = 0.5 + Math.random() * 1.4;
    seed[i * 3 + 2] = 0.4 + Math.random() * 0.9;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 3));

  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthTest: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uTime: { value: 0 },
      uTint: { value: new THREE.Vector3(1.0, 0.88, 0.70) },
      uStrength: { value: 0.5 },
      uSplitOn: { value: 0.0 },
      uSplitX: { value: 0.5 },
      uResolution: { value: new THREE.Vector2(window.innerWidth, window.innerHeight) },
    },
    vertexShader: /* glsl */`
      attribute vec3 aSeed;
      uniform float uTime;
      varying float vAlpha;
      varying float vDepth;
      void main() {
        vec3 p = position;
        p.x += sin(uTime * 0.35 * aSeed.y + aSeed.x) * 0.14;
        p.y += cos(uTime * 0.28 * aSeed.y + aSeed.x * 1.7) * 0.11 + mod(uTime * 0.04 * aSeed.y, 0.6) - 0.3;
        p.z += sin(uTime * 0.22 + aSeed.x * 2.3) * 0.10;
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        vDepth = max(-mv.z, 0.2);
        vAlpha = (0.35 + 0.65 * sin(uTime * 1.2 * aSeed.y + aSeed.x * 3.0) * 0.5 + 0.5) * aSeed.z;
        gl_PointSize = clamp((16.0 / vDepth) * aSeed.z, 1.5, 8.5);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */`
      precision highp float;
      uniform vec3 uTint;
      uniform float uStrength;
      uniform float uSplitOn;
      uniform float uSplitX;
      uniform vec2 uResolution;
      varying float vAlpha;
      varying float vDepth;
      void main() {
        if (uSplitOn > 0.5 && (gl_FragCoord.x / max(uResolution.x, 1.0)) < uSplitX) discard;
        vec2 c = gl_PointCoord - 0.5;
        float r2 = dot(c, c);
        if (r2 > 0.25) discard;
        float soft = exp(-r2 * 18.0);
        vec3 col = uTint * (soft * vAlpha * uStrength * 0.38);
        gl_FragColor = vec4(col, vDepth);
      }
    `,
  });
  return { points: new THREE.Points(geo, mat), mat };
}

function disposeCurrentStage() {
  if (stageMesh) {
    stageScene.remove(stageMesh);
    stageMesh.geometry.dispose();
    stageMesh.material.dispose();
    stageMesh = null;
    stageMaterial = null;
  }
  if (bgStageMesh) {
    stageScene.remove(bgStageMesh);
    bgStageMesh.geometry.dispose();
    bgStageMesh.material.dispose();
    bgStageMesh = null;
    bgStageMaterial = null;
  }
  if (dustPoints) {
    stageScene.remove(dustPoints);
    dustPoints.geometry.dispose();
    dustMaterial.dispose();
    dustPoints = null;
    dustMaterial = null;
  }
  if (currentStage) {
    Object.values(currentStage.textures).forEach((t) => t?.dispose?.());
    currentStage = null;
  }
}

function resetCameraToStage() {
  const b = currentStage?.bounds || { zNear: 1.4, zHero: 3.6, heroPivot: 3.8, zMed: 5.0, zFar: 16.0, sceneScale: 4.5 };
  // Apply ~14% VFX virtual-production overscan so wide 3D crane/dolly moves stay 100% edge-to-edge full frame!
  const baseFov = Math.max(30, (currentStage?.dims?.vfovDeg || 45) * 0.85);
  state.targetFov = baseFov;
  camera.fov = baseFov;
  camera.updateProjectionMatrix();

  let closest = PRIME_LENSES[1];
  for (const l of PRIME_LENSES) {
    if (Math.abs(l.fov - baseFov) < Math.abs(closest.fov - baseFov)) closest = l;
  }
  state.lensId = closest.id;

  const pivotZ = b.heroPivot || Math.min(b.zMed, 4.4);
  camera.position.set(0, 0, 0.01);
  orbit.target.set(0, 0, -pivotZ);
  orbit.minDistance = Math.max(0.65, pivotZ * 0.24);
  orbit.maxDistance = pivotZ * 1.45;
  orbit.minAzimuthAngle = -0.60;
  orbit.maxAzimuthAngle = 0.60;
  orbit.minPolarAngle = Math.PI * 0.30;
  orbit.maxPolarAngle = Math.PI * 0.70;
  orbit.update();
  swayPhase = 0;

  const slFocus = $('sl-focus');
  slFocus.min = Math.max(0.5, b.zNear * 0.7).toFixed(1);
  slFocus.max = Math.min(30, b.zFar * 1.15).toFixed(1);
  state.focusDist = b.zHero || pivotZ;
  state.targetFocusDist = state.focusDist;

  syncLensUI();
  syncOpticsDockUI();
  updateCameraSlate();
}

async function mountStageMaps({ colorImg, depthImg, normalsImg, roughnessImg, meta, rigId }) {
  disposeCurrentStage();
  const stage = await buildStageFromMaps({ colorImg, depthImg, normalsImg, roughnessImg, meta });
  currentStage = stage;
  state.currentSetMeta = meta;

  // Layer 1: High-resolution silhouette-trimmed hero 3D mesh
  stageMaterial = new THREE.ShaderMaterial({
    vertexShader: CINEMA_VERTEX_SHADER,
    fragmentShader: CINEMA_FRAGMENT_SHADER,
    uniforms: createStageUniforms(stage, false),
    side: THREE.DoubleSide,
  });
  stageMesh = new THREE.Mesh(stage.geometry, stageMaterial);
  stageScene.add(stageMesh);

  // Layer 2: Depth-dilated background disocclusion fill mesh (seals parallax reveal with zero cracks!)
  if (stage.bgGeometry) {
    bgStageMaterial = new THREE.ShaderMaterial({
      vertexShader: CINEMA_VERTEX_SHADER,
      fragmentShader: CINEMA_FRAGMENT_SHADER,
      uniforms: createStageUniforms(stage, true),
      side: THREE.DoubleSide,
    });
    bgStageMesh = new THREE.Mesh(stage.bgGeometry, bgStageMaterial);
    stageScene.add(bgStageMesh);
  }

  // Real 3D depth-tested floating atmospheric dust motes
  const dust = createCinemaDust(stage.bounds);
  dustPoints = dust.points;
  dustMaterial = dust.mat;
  stageScene.add(dustPoints);

  state.keyframes = [];
  state.playingDolly = false;
  renderKeyframeStrip();

  resetCameraToStage();
  applyRig(rigId || meta.defaultRig || 'xmas', true);
  updateSetPillsUI();
  updateCameraSlate();
}

async function loadSetById(setId) {
  const meta = state.sets.find((s) => s.id === setId);
  if (!meta) return;
  setLoading(true, `Building 3D stage: ${meta.name}…`);
  try {
    state.currentSetId = meta.id;
    const base = `./sets/${meta.id}`;
    const [colorImg, depthImg, normalsImg, roughnessImg] = await Promise.all([
      loadImage(`${base}/${meta.files.color}`),
      meta.files.depth ? loadImage(`${base}/${meta.files.depth}`) : Promise.resolve(null),
      meta.files.normals ? loadImage(`${base}/${meta.files.normals}`).catch(() => null) : Promise.resolve(null),
      meta.files.roughness ? loadImage(`${base}/${meta.files.roughness}`).catch(() => null) : Promise.resolve(null),
    ]);
    await mountStageMaps({ colorImg, depthImg, normalsImg, roughnessImg, meta, rigId: meta.defaultRig });
  } catch (err) {
    console.error(err);
    showToast(`Failed to load set: ${err.message}`, 4000);
  } finally {
    setLoading(false);
  }
}

// ---- Sync Uniforms Before Each Render (Layer 1 + Layer 2 + 3D Dust) ----
function applyUniformsToMaterial(mat, timeSec) {
  const u = mat.uniforms;
  const S = currentStage?.bounds?.sceneScale || 4.5;

  u.uLightCount.value = Math.min(state.lights.length, MAX_LIGHTS);
  for (let i = 0; i < MAX_LIGHTS; i++) {
    const l = state.lights[i];
    if (!l) {
      u.uLightCol.value[i].set(0, 0, 0);
      continue;
    }
    const [r, g, b] = getLightRgb01(l);
    u.uLightPos.value[i].copy(l.pos);
    u.uLightAim.value[i].copy(l.aim).normalize();
    u.uLightCol.value[i].set(r * l.intensity, g * l.intensity, b * l.intensity);
    u.uLightRange.value[i] = l.range * S;
    u.uLightGobo.value[i] = l.gobo;
    u.uLightGoboScale.value[i] = l.goboScale;
  }

  u.uAmbient.value = state.ambient;
  u.uPlateBlend.value = state.plateBlend;
  u.uRtEnabled.value = state.rtEnabled ? 1.0 : 0.0;
  u.uRtQuality.value = state.rtQuality;
  u.uRtAo.value = state.rtAo;
  u.uRtGi.value = state.rtGi;
  u.uRtRefl.value = state.rtRefl;
  u.uRoughBias.value = state.roughBias;
  u.uSoftShadow.value = state.softShadow;
  u.uVolumetric.value = state.volumetric;
  u.uViewMode.value = state.viewMode;
  u.uSplitOn.value = state.splitOn && (state.viewMode < 2 || state.viewMode === 5) ? 1.0 : 0.0;
  u.uSplitX.value = state.splitX;
  u.uResolution.value.set(canvas.width, canvas.height);
  u.uTime.value = timeSec;
}

function syncShaderUniforms(timeSec) {
  if (stageMaterial) applyUniformsToMaterial(stageMaterial, timeSec);
  if (bgStageMaterial) applyUniformsToMaterial(bgStageMaterial, timeSec);
  if (dustPoints && dustMaterial) {
    const showDust = state.viewMode === 0 && state.rtEnabled && state.volumetric > 0.08;
    dustPoints.visible = showDust;
    if (showDust) {
      const k = state.lights[0];
      const [r, g, b] = k ? getLightRgb01(k) : [1.0, 0.9, 0.75];
      dustMaterial.uniforms.uTime.value = timeSec;
      dustMaterial.uniforms.uTint.value.set(0.35 + r * 0.75, 0.35 + g * 0.75, 0.35 + b * 0.75);
      dustMaterial.uniforms.uStrength.value = state.volumetric;
      dustMaterial.uniforms.uSplitOn.value = state.splitOn ? 1.0 : 0.0;
      dustMaterial.uniforms.uSplitX.value = state.splitX;
      dustMaterial.uniforms.uResolution.value.set(canvas.width, canvas.height);
    }
  }
}

// ---- Render One Complete Frame ----
function renderFrame(timeSec) {
  if (stageMaterial) syncShaderUniforms(timeSec);

  const lensObj = PRIME_LENSES.find((l) => l.id === state.lensId) || PRIME_LENSES[1];
  const isDiagnostic = state.viewMode >= 2 && state.viewMode <= 4;

  const isMeshMode = state.viewMode === 5;
  post.render(stageScene, camera, {
    focusDist: state.focusDist,
    aperture: (isDiagnostic || isMeshMode) ? 0 : state.aperture * lensObj.dofMul,
    exposure: isDiagnostic ? 1.0 : (isMeshMode ? 1.05 : state.exposure),
    bloom: isDiagnostic ? 0 : (isMeshMode ? 0.16 : state.bloom),
    anamorphic: (isDiagnostic || isMeshMode) ? 0 : state.anamorphic,
    lut: (isDiagnostic || isMeshMode) ? 0 : state.lut,
    grain: isDiagnostic ? 0 : state.grain,
    vignette: isDiagnostic ? 0 : state.vignette,
    letterbox: state.scopeOn,
    splitOn: state.splitOn && !isDiagnostic,
    splitX: state.splitX,
    rawPass: isDiagnostic,
    time: timeSec,
  });

  if (state.showGizmos && !state.cleanHud) {
    // Billboard fixture rings toward camera
    for (const l of state.lights) {
      if (l.ringMesh) l.ringMesh.lookAt(camera.position);
    }
    renderer.setRenderTarget(null);
    renderer.clearDepth();
    renderer.render(gizmoScene, camera);
  }
}

// ---- Keyframe Dolly / Crane Director ----
function captureKeyframe() {
  state.keyframes.push({
    pos: camera.position.clone(),
    target: orbit.target.clone(),
    fov: camera.fov,
    focusDist: state.focusDist,
    aperture: state.aperture,
  });
  renderKeyframeStrip();
  showToast(`Keyframe #${state.keyframes.length} stored`);
}

function renderKeyframeStrip() {
  const strip = $('kf-strip');
  strip.innerHTML = '';
  state.keyframes.forEach((kf, i) => {
    const btn = document.createElement('button');
    btn.className = 'kf-chip';
    btn.textContent = `K${i + 1}`;
    btn.title = `Jump to Keyframe ${i + 1} (Right-click to delete)`;
    btn.onclick = () => {
      state.playingDolly = false;
      $('btn-play-kf').textContent = '▶ Play';
      camera.position.copy(kf.pos);
      orbit.target.copy(kf.target);
      state.targetFov = kf.fov;
      camera.fov = kf.fov;
      camera.updateProjectionMatrix();
      state.focusDist = kf.focusDist;
      state.targetFocusDist = kf.focusDist;
      state.aperture = kf.aperture;
      orbit.update();
      syncOpticsDockUI();
      updateCameraSlate();
    };
    btn.oncontextmenu = (e) => {
      e.preventDefault();
      state.keyframes.splice(i, 1);
      renderKeyframeStrip();
    };
    strip.appendChild(btn);
  });
}

function buildDollyPath() {
  const b = currentStage?.bounds || { heroPivot: 3.8, zMed: 5.0, sceneScale: 4.5 };
  const pZ = b.heroPivot || 3.8;
  let pts = state.keyframes;
  if (pts.length < 2) {
    // Dramatic 3D Steadicam crane & fly-in swoop showcasing true foreground-to-background depth parallax
    pts = [
      { pos: new THREE.Vector3(-0.72, 0.16, 0.10), target: new THREE.Vector3(0, -0.05, -pZ), fov: 45, focusDist: pZ * 0.85, aperture: 0.28 },
      { pos: new THREE.Vector3(0.0, -0.06, -0.82), target: new THREE.Vector3(0, -0.05, -pZ), fov: 42, focusDist: pZ * 0.96, aperture: 0.44 },
      { pos: new THREE.Vector3(0.72, 0.18, 0.08), target: new THREE.Vector3(0, -0.05, -pZ), fov: 45, focusDist: pZ * 0.90, aperture: 0.30 },
    ];
  }
  const posCurve = new THREE.CatmullRomCurve3(pts.map((k) => k.pos.clone()));
  const tgtCurve = new THREE.CatmullRomCurve3(pts.map((k) => k.target.clone()));
  return { pts, posCurve, tgtCurve };
}

function toggleDollyPlayback() {
  if (state.playingDolly) {
    state.playingDolly = false;
    $('btn-play-kf').textContent = '▶ Play';
    $('btn-play-kf').classList.remove('active');
    return;
  }
  state.dollyPath = buildDollyPath();
  state.dollyElapsed = 0;
  state.dollyDuration = Math.max(4.5, (state.dollyPath.pts.length - 1) * 3.0);
  state.playingDolly = true;
  $('btn-play-kf').textContent = '❚❚ Stop';
  $('btn-play-kf').classList.add('active');
}

function stepDolly(dt) {
  if (!state.playingDolly || !state.dollyPath) return;
  state.dollyElapsed += dt;
  const raw = (state.dollyElapsed % state.dollyDuration) / state.dollyDuration;
  // Smooth ease-in-out ping-pong or forward loop
  const u = raw < 0.5 ? raw * 2 : (1 - raw) * 2;
  const ease = u * u * (3 - 2 * u);

  const { pts, posCurve, tgtCurve } = state.dollyPath;
  camera.position.copy(posCurve.getPoint(ease));
  orbit.target.copy(tgtCurve.getPoint(ease));

  // Interpolate scalar optics along spline
  const seg = ease * (pts.length - 1);
  const i0 = Math.min(pts.length - 2, Math.floor(seg));
  const f = seg - i0;
  const k0 = pts[i0], k1 = pts[i0 + 1];
  const fov = THREE.MathUtils.lerp(k0.fov, k1.fov, f);
  camera.fov = fov;
  state.targetFov = fov;
  camera.updateProjectionMatrix();
  state.focusDist = THREE.MathUtils.lerp(k0.focusDist, k1.focusDist, f);
  state.targetFocusDist = state.focusDist;
  state.aperture = THREE.MathUtils.lerp(k0.aperture, k1.aperture, f);
  orbit.update();
}

// ---- WebM Video Recorder ----
let mediaRecorder = null;
let recChunks = [];

function toggleWebMRecording() {
  const btn = $('btn-rec-webm');
  const tally = $('slate-tally');
  if (mediaRecorder && mediaRecorder.state === 'recording') {
    mediaRecorder.stop();
    btn.classList.remove('recording');
    btn.textContent = '● REC';
    tally.classList.remove('recording');
    return;
  }
  try {
    const stream = canvas.captureStream(30);
    const mime = MediaRecorder.isTypeSupported('video/webm;codecs=vp9')
      ? 'video/webm;codecs=vp9'
      : 'video/webm';
    mediaRecorder = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 10_000_000 });
    recChunks = [];
    mediaRecorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) recChunks.push(e.data);
    };
    mediaRecorder.onstop = () => {
      const blob = new Blob(recChunks, { type: mime });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `lumina-stage-${state.currentSetId || 'clip'}-${Date.now()}.webm`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      showToast('Saved WebM cinema recording');
    };
    mediaRecorder.start();
    btn.classList.add('recording');
    btn.textContent = '■ STOP';
    tally.classList.add('recording');
    showToast('Recording live canvas at 30fps…');
  } catch (err) {
    showToast(`Recording unsupported: ${err.message}`, 3500);
  }
}

// ---- UI Rendering & Wiring ----
function updateCameraSlate() {
  const setName = (state.currentSetMeta?.name || 'CUSTOM STAGE').toUpperCase();
  const rigName = (CINEMA_RIGS[state.currentRigId]?.name || 'CUSTOM RIG').toUpperCase();
  const lens = PRIME_LENSES.find((l) => l.id === state.lensId)?.label || `${Math.round(camera.fov)}°`;
  const lut = LUT_NAMES[state.lut] || 'ACES';
  const rtLabel = state.rtEnabled ? ['RT FAST', 'RT STUDIO', 'RT CINEMA'][state.rtQuality] : 'RT OFF';
  $('slate-set-name').textContent = setName;
  $('slate-rig-name').textContent = rigName;
  $('slate-meta').textContent = `${lens} · ${apertureToFStop(state.aperture)} · FOCUS ${state.focusDist.toFixed(1)}m · ${lut.toUpperCase()} · ${rtLabel}`;
}

function updateSetPillsUI() {
  const wrap = $('set-pills');
  wrap.innerHTML = '';
  state.sets.forEach((s, idx) => {
    const btn = document.createElement('button');
    btn.className = `set-pill ${s.id === state.currentSetId ? 'active' : ''}`;
    btn.textContent = s.shortName || s.name;
    btn.title = `${s.name} — ${s.description || ''} (Key ${idx + 1})`;
    btn.onclick = () => loadSetById(s.id);
    wrap.appendChild(btn);
  });
}

function renderRigGrid() {
  const grid = $('rig-grid');
  grid.innerHTML = '';
  Object.values(CINEMA_RIGS).forEach((rig) => {
    const btn = document.createElement('button');
    btn.className = `rig-card ${rig.id === state.currentRigId ? 'active' : ''}`;
    const dots = rig.lights
      .slice(0, 3)
      .map((l) => {
        const hex = l.useKelvin ? rgbToHex(kelvinToRgb(l.kelvin)) : l.color;
        return `<span class="rig-dot" style="background:${hex};color:${hex}"></span>`;
      })
      .join('');
    btn.innerHTML = `
      <div class="rig-card-top">
        <span class="rig-name">${rig.name}</span>
        <span class="rig-dots">${dots}</span>
      </div>
      <div class="rig-tag">${rig.tag}</div>
    `;
    btn.onclick = () => applyRig(rig.id);
    grid.appendChild(btn);
  });
}

function renderLightList() {
  $('light-count-label').textContent = String(state.lights.length);
  const list = $('light-list');
  list.innerHTML = '';
  state.lights.forEach((l, idx) => {
    const hex = getLightColorHex(l);
    const row = document.createElement('div');
    row.className = `light-item ${idx === state.selectedLightIdx ? 'active' : ''}`;
    row.innerHTML = `
      <span class="light-swatch" style="background:${hex};box-shadow:0 0 8px ${hex}"></span>
      <span class="light-item-name">${l.name}</span>
      <span class="light-role">${l.role}</span>
    `;
    row.onclick = () => selectLight(idx);
    list.appendChild(row);
  });
  $('light-editor').classList.toggle('hidden', state.lights.length === 0);
}

function syncLightEditorUI() {
  const l = state.lights[state.selectedLightIdx];
  if (!l) return;
  $('sel-light-title').textContent = l.name;
  $('btn-mode-kelvin').classList.toggle('active', l.useKelvin);
  $('btn-mode-gel').classList.toggle('active', !l.useKelvin);
  $('kelvin-row').classList.toggle('hidden', !l.useKelvin);
  $('gel-row').classList.toggle('hidden', l.useKelvin);

  $('sl-kelvin').value = String(l.kelvin);
  $('val-kelvin').textContent = `${Math.round(l.kelvin)} K`;
  $('in-gel').value = l.color;
  $('val-gel').textContent = l.color.toLowerCase();

  $('sl-intensity').value = String(l.intensity);
  $('val-intensity').textContent = l.intensity.toFixed(2);
  $('sl-range').value = String(l.range);
  $('val-range').textContent = `${l.range.toFixed(2)}×`;

  document.querySelectorAll('#gobo-grid .chip-btn').forEach((b) => {
    b.classList.toggle('active', Number(b.dataset.gobo) === l.gobo);
  });
  $('gobo-scale-row').classList.toggle('hidden', l.gobo === 0);
  $('sl-gobo-scale').value = String(l.goboScale);
  $('val-gobo-scale').textContent = l.goboScale.toFixed(2);

  const { yaw, pitch } = dirToYawPitch(l.aim);
  $('sl-aim-yaw').value = String(yaw);
  $('val-aim-yaw').textContent = `${yaw}°`;
  $('sl-aim-pitch').value = String(pitch);
  $('val-aim-pitch').textContent = `${pitch}°`;
}

function syncLensUI() {
  document.querySelectorAll('#lens-strip button').forEach((b) => {
    b.classList.toggle('active', b.dataset.lens === state.lensId);
  });
}

function syncOpticsDockUI() {
  $('sl-aperture').value = String(state.aperture);
  $('val-aperture').textContent = apertureToFStop(state.aperture);
  $('sl-focus').value = String(state.focusDist.toFixed(1));
  $('val-focus').textContent = `${state.focusDist.toFixed(1)}m`;
}

function syncAllControlsUI() {
  renderRigGrid();
  renderLightList();
  syncLightEditorUI();
  syncLensUI();
  syncOpticsDockUI();

  // Ray tracing tab
  $('chk-rt').checked = state.rtEnabled;
  document.querySelectorAll('#rt-quality-seg button').forEach((b) => {
    b.classList.toggle('active', Number(b.dataset.q) === state.rtQuality);
  });
  const setSl = (slId, valId, v, fmt = (x) => x.toFixed(2)) => {
    $(slId).value = String(v);
    $(valId).textContent = fmt(v);
  };
  setSl('sl-rtao', 'val-rtao', state.rtAo);
  setSl('sl-rtgi', 'val-rtgi', state.rtGi);
  setSl('sl-rtrefl', 'val-rtrefl', state.rtRefl);
  setSl('sl-roughbias', 'val-roughbias', state.roughBias, (x) => (x >= 0 ? `+${x.toFixed(2)}` : x.toFixed(2)));
  setSl('sl-softshadow', 'val-softshadow', state.softShadow);
  setSl('sl-volumetric', 'val-volumetric', state.volumetric);
  setSl('sl-ambient', 'val-ambient', state.ambient);
  setSl('sl-plateblend', 'val-plateblend', state.plateBlend);

  // Grade tab
  document.querySelectorAll('#lut-grid .chip-btn').forEach((b) => {
    b.classList.toggle('active', Number(b.dataset.lut) === state.lut);
  });
  setSl('sl-exposure', 'val-exposure', state.exposure);
  setSl('sl-bloom', 'val-bloom', state.bloom);
  setSl('sl-anamorphic', 'val-anamorphic', state.anamorphic);
  setSl('sl-grain', 'val-grain', state.grain);
  setSl('sl-vignette', 'val-vignette', state.vignette);
}

function initStaticControls() {
  document.body.classList.add('inspector-open');

  // Gel swatches
  const swWrap = $('gel-swatches');
  GEL_PRESETS.forEach((hex) => {
    const b = document.createElement('button');
    b.className = 'gel-swatch';
    b.style.background = hex;
    b.title = hex;
    b.onclick = () => {
      const l = state.lights[state.selectedLightIdx];
      if (!l) return;
      l.useKelvin = false;
      l.color = hex;
      updateLightGizmoVisual(l);
      renderLightList();
      syncLightEditorUI();
    };
    swWrap.appendChild(b);
  });

  // Gobo chips
  const goboWrap = $('gobo-grid');
  GOBO_NAMES.forEach((name, idx) => {
    const b = document.createElement('button');
    b.className = 'chip-btn';
    b.dataset.gobo = String(idx);
    b.textContent = name;
    b.onclick = () => {
      const l = state.lights[state.selectedLightIdx];
      if (!l) return;
      l.gobo = idx;
      syncLightEditorUI();
    };
    goboWrap.appendChild(b);
  });

  // LUT chips
  const lutWrap = $('lut-grid');
  LUT_NAMES.forEach((name, idx) => {
    const b = document.createElement('button');
    b.className = 'chip-btn';
    b.dataset.lut = String(idx);
    b.textContent = name;
    b.onclick = () => {
      state.lut = idx;
      syncAllControlsUI();
      updateCameraSlate();
    };
    lutWrap.appendChild(b);
  });

  // Prime lens buttons
  const lensWrap = $('lens-strip');
  PRIME_LENSES.forEach((lens) => {
    const b = document.createElement('button');
    b.dataset.lens = lens.id;
    b.textContent = lens.label;
    b.onclick = () => {
      state.lensId = lens.id;
      state.targetFov = lens.fov;
      syncLensUI();
      updateCameraSlate();
    };
    lensWrap.appendChild(b);
  });

  // Inspector tabs
  document.querySelectorAll('.insp-tab').forEach((tab) => {
    tab.onclick = () => {
      const name = tab.dataset.tab;
      document.querySelectorAll('.insp-tab').forEach((t) => t.classList.toggle('active', t === tab));
      document.querySelectorAll('.insp-pane').forEach((p) => p.classList.toggle('active', p.dataset.pane === name));
    };
  });

  // Buffer inspector segmented control
  document.querySelectorAll('#buffer-seg button').forEach((btn) => {
    btn.onclick = () => setViewMode(Number(btn.dataset.view));
  });

  // Top bar buttons
  $('btn-split').onclick = () => setSplit(!state.splitOn);
  $('btn-scope').onclick = () => setScope(!state.scopeOn);
  $('btn-gizmos').onclick = () => {
    state.showGizmos = !state.showGizmos;
    syncGizmoVisibility();
  };
  $('btn-hud').onclick = () => setCleanHud(!state.cleanHud);
  $('btn-restore-hud').onclick = () => setCleanHud(false);
  $('btn-toggle-inspector').onclick = () => {
    state.inspectorOpen = !state.inspectorOpen;
    document.body.classList.toggle('inspector-open', state.inspectorOpen);
    $('btn-toggle-inspector').classList.toggle('active', state.inspectorOpen);
  };

  $('btn-snap-png').onclick = () => {
    renderFrame(performance.now() * 0.001);
    const a = document.createElement('a');
    a.href = canvas.toDataURL('image/png');
    a.download = `lumina-stage-${state.currentSetId || 'frame'}-${Date.now()}.png`;
    a.click();
    showToast('Saved PNG cinema still');
  };

  $('btn-export-glb').onclick = async () => {
    if (!currentStage) return;
    showToast('Exporting 3D stage mesh as GLB…');
    try {
      await exportStageGLB(
        currentStage.geometry,
        currentStage.textures.colorTex,
        `lumina-stage-${state.currentSetId || 'set'}.glb`
      );
      showToast('GLB mesh downloaded');
    } catch (err) {
      showToast(`GLB export failed: ${err.message}`, 3500);
    }
  };

  // Light actions & sliders
  $('btn-add-light').onclick = () => {
    if (state.lights.length >= MAX_LIGHTS) {
      showToast('Maximum 6 studio lights reached');
      return;
    }
    const b = currentStage?.bounds || { zMed: 5.0, sceneScale: 5.0 };
    const idx = state.lights.length;
    const pos = new THREE.Vector3((idx % 2 === 0 ? -0.25 : 0.25) * b.sceneScale, 0.2 * b.sceneScale, -b.zMed * 0.75);
    const aim = new THREE.Vector3(0, 0, -b.zMed).sub(pos).normalize();
    const l = {
      name: `Studio Light ${idx + 1}`,
      role: 'ACCENT',
      color: '#ffd27d',
      kelvin: 3800,
      useKelvin: true,
      intensity: 2.0,
      range: 1.2,
      gobo: 4,
      goboScale: 1.0,
      pos,
      aim,
    };
    state.lights.push(l);
    buildLightGizmo(l, idx);
    updateLightGizmoVisual(l);
    selectLight(idx);
  };

  $('btn-aim-center').onclick = () => {
    const l = state.lights[state.selectedLightIdx];
    if (!l) return;
    const zC = -(currentStage?.bounds?.zMed || 5.0);
    l.aim.set(0, 0, zC).sub(l.pos).normalize();
    updateLightGizmoVisual(l);
    syncLightEditorUI();
  };

  $('btn-del-light').onclick = () => {
    if (state.lights.length <= 1) {
      showToast('Keep at least one light on the stage');
      return;
    }
    const idx = state.selectedLightIdx;
    const l = state.lights[idx];
    transformControls.detach();
    if (l.anchor) gizmoScene.remove(l.anchor);
    if (l.aimLine) gizmoScene.remove(l.aimLine);
    state.lights.splice(idx, 1);
    state.lights.forEach((item, i) => {
      if (item.anchor) {
        item.anchor.userData.lightIndex = i;
        item.bulbMesh.userData.lightIndex = i;
        item.ringMesh.userData.lightIndex = i;
      }
    });
    selectLight(Math.max(0, idx - 1));
  };

  $('btn-mode-kelvin').onclick = () => {
    const l = state.lights[state.selectedLightIdx];
    if (!l) return;
    l.useKelvin = true;
    updateLightGizmoVisual(l);
    renderLightList();
    syncLightEditorUI();
  };

  $('btn-mode-gel').onclick = () => {
    const l = state.lights[state.selectedLightIdx];
    if (!l) return;
    l.useKelvin = false;
    l.color = getLightColorHex({ ...l, useKelvin: true });
    updateLightGizmoVisual(l);
    renderLightList();
    syncLightEditorUI();
  };

  $('sl-kelvin').oninput = (e) => {
    const l = state.lights[state.selectedLightIdx];
    if (!l) return;
    l.kelvin = Number(e.target.value);
    $('val-kelvin').textContent = `${Math.round(l.kelvin)} K`;
    updateLightGizmoVisual(l);
    renderLightList();
  };

  $('in-gel').oninput = (e) => {
    const l = state.lights[state.selectedLightIdx];
    if (!l) return;
    l.useKelvin = false;
    l.color = e.target.value;
    $('val-gel').textContent = l.color.toLowerCase();
    updateLightGizmoVisual(l);
    renderLightList();
  };

  $('sl-intensity').oninput = (e) => {
    const l = state.lights[state.selectedLightIdx];
    if (!l) return;
    l.intensity = Number(e.target.value);
    $('val-intensity').textContent = l.intensity.toFixed(2);
  };

  $('sl-range').oninput = (e) => {
    const l = state.lights[state.selectedLightIdx];
    if (!l) return;
    l.range = Number(e.target.value);
    $('val-range').textContent = `${l.range.toFixed(2)}×`;
  };

  $('sl-gobo-scale').oninput = (e) => {
    const l = state.lights[state.selectedLightIdx];
    if (!l) return;
    l.goboScale = Number(e.target.value);
    $('val-gobo-scale').textContent = l.goboScale.toFixed(2);
  };

  const onAimSlider = () => {
    const l = state.lights[state.selectedLightIdx];
    if (!l) return;
    const yaw = Number($('sl-aim-yaw').value);
    const pitch = Number($('sl-aim-pitch').value);
    $('val-aim-yaw').textContent = `${yaw}°`;
    $('val-aim-pitch').textContent = `${pitch}°`;
    l.aim.copy(yawPitchToDir(yaw, pitch));
    updateLightGizmoVisual(l);
  };
  $('sl-aim-yaw').oninput = onAimSlider;
  $('sl-aim-pitch').oninput = onAimSlider;

  // Ray Tracing controls
  $('chk-rt').onchange = (e) => {
    state.rtEnabled = e.target.checked;
    updateCameraSlate();
  };
  document.querySelectorAll('#rt-quality-seg button').forEach((btn) => {
    btn.onclick = () => {
      state.rtQuality = Number(btn.dataset.q);
      document.querySelectorAll('#rt-quality-seg button').forEach((b) => b.classList.toggle('active', b === btn));
      updateCameraSlate();
    };
  });

  const bindRange = (slId, valId, key, fmt = (v) => v.toFixed(2), after) => {
    $(slId).oninput = (e) => {
      const v = Number(e.target.value);
      state[key] = v;
      $(valId).textContent = fmt(v);
      after?.(v);
    };
  };

  bindRange('sl-rtao', 'val-rtao', 'rtAo');
  bindRange('sl-rtgi', 'val-rtgi', 'rtGi');
  bindRange('sl-rtrefl', 'val-rtrefl', 'rtRefl');
  bindRange('sl-roughbias', 'val-roughbias', 'roughBias', (x) => (x >= 0 ? `+${x.toFixed(2)}` : x.toFixed(2)));
  bindRange('sl-softshadow', 'val-softshadow', 'softShadow');
  bindRange('sl-volumetric', 'val-volumetric', 'volumetric');
  bindRange('sl-ambient', 'val-ambient', 'ambient');
  bindRange('sl-plateblend', 'val-plateblend', 'plateBlend');

  bindRange('sl-exposure', 'val-exposure', 'exposure');
  bindRange('sl-bloom', 'val-bloom', 'bloom');
  bindRange('sl-anamorphic', 'val-anamorphic', 'anamorphic');
  bindRange('sl-grain', 'val-grain', 'grain');
  bindRange('sl-vignette', 'val-vignette', 'vignette');

  // Camera dock controls
  $('sl-aperture').oninput = (e) => {
    state.aperture = Number(e.target.value);
    $('val-aperture').textContent = apertureToFStop(state.aperture);
    updateCameraSlate();
  };
  $('sl-focus').oninput = (e) => {
    state.focusDist = Number(e.target.value);
    state.targetFocusDist = state.focusDist;
    $('val-focus').textContent = `${state.focusDist.toFixed(1)}m`;
    updateCameraSlate();
  };
  $('btn-pick-focus').onclick = () => {
    state.pickFocusMode = !state.pickFocusMode;
    document.body.classList.toggle('focus-pick-mode', state.pickFocusMode);
    $('btn-pick-focus').classList.toggle('active', state.pickFocusMode);
    if (state.pickFocusMode) showToast('Click any surface to rack focus');
  };
  $('btn-sway').onclick = () => {
    state.parallaxSway = !state.parallaxSway;
    $('btn-sway').classList.toggle('active', state.parallaxSway);
    if (state.parallaxSway) showToast('3D Steadicam parallax active');
  };
  $('btn-reset-cam').onclick = resetCameraToStage;

  $('btn-add-kf').onclick = captureKeyframe;
  $('btn-play-kf').onclick = toggleDollyPlayback;
  $('btn-clear-kf').onclick = () => {
    state.keyframes = [];
    state.playingDolly = false;
    $('btn-play-kf').textContent = '▶ Play';
    $('btn-play-kf').classList.remove('active');
    renderKeyframeStrip();
    showToast('Keyframes cleared');
  };
  $('btn-rec-webm').onclick = toggleWebMRecording;

  // Interactive A/B Split Wipe dragging
  const splitHandle = $('split-handle');
  let draggingSplit = false;
  splitHandle.addEventListener('pointerdown', (e) => {
    draggingSplit = true;
    splitHandle.setPointerCapture(e.pointerId);
    orbit.enabled = false;
  });
  splitHandle.addEventListener('pointermove', (e) => {
    if (!draggingSplit) return;
    setSplit(true, THREE.MathUtils.clamp(e.clientX / window.innerWidth, 0.04, 0.96));
  });
  splitHandle.addEventListener('pointerup', () => {
    draggingSplit = false;
    orbit.enabled = true;
  });

  // Canvas pointer click: select light gizmo OR Shift+Click / Focus-Pick to rack focus
  let downXY = [0, 0];
  canvas.addEventListener('pointerdown', (e) => {
    downXY = [e.clientX, e.clientY];
  });
  canvas.addEventListener('pointerup', (e) => {
    if (Math.hypot(e.clientX - downXY[0], e.clientY - downXY[1]) > 5) return;
    const rect = canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1
    );
    raycaster.setFromCamera(ndc, camera);

    if (e.shiftKey || state.pickFocusMode) {
      if (!stageMesh) return;
      const targets = bgStageMesh ? [stageMesh, bgStageMesh] : [stageMesh];
      const hits = raycaster.intersectObjects(targets, false);
      if (hits.length > 0) {
        const viewPt = hits[0].point.clone().applyMatrix4(camera.matrixWorldInverse);
        const depthM = Math.max(0.4, -viewPt.z);
        state.targetFocusDist = depthM;
        if (state.aperture < 0.3) state.aperture = 0.55;
        syncOpticsDockUI();
        updateCameraSlate();

        const ret = $('focus-reticle');
        ret.style.left = `${e.clientX}px`;
        ret.style.top = `${e.clientY}px`;
        $('focus-reticle-label').textContent = `${depthM.toFixed(2)}m`;
        ret.classList.add('show');
        clearTimeout(ret._t);
        ret._t = setTimeout(() => ret.classList.remove('show'), 1100);
      }
      if (state.pickFocusMode) {
        state.pickFocusMode = false;
        document.body.classList.remove('focus-pick-mode');
        $('btn-pick-focus').classList.remove('active');
      }
      return;
    }

    // Check if user clicked a studio light fixture in 3D
    if (state.showGizmos && !state.cleanHud) {
      const bulbs = state.lights.map((l) => l.bulbMesh).filter(Boolean);
      const hits = raycaster.intersectObjects(bulbs, false);
      if (hits.length > 0 && hits[0].object.userData.lightIndex != null) {
        selectLight(hits[0].object.userData.lightIndex);
      }
    }
  });

  // Drag & Drop custom RGB + depth + normal images onto the viewport
  let dragDepth = 0;
  window.addEventListener('dragenter', (e) => {
    e.preventDefault();
    dragDepth++;
    $('drop-overlay').classList.remove('hidden');
  });
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) $('drop-overlay').classList.add('hidden');
  });
  window.addEventListener('drop', async (e) => {
    e.preventDefault();
    dragDepth = 0;
    $('drop-overlay').classList.add('hidden');
    const files = [...(e.dataTransfer?.files || [])].filter((f) => f.type.startsWith('image/'));
    if (!files.length) return;
    const findFile = (re) => files.find((f) => re.test(f.name));
    const depthFile = findFile(/depth/i);
    const normFile = findFile(/norm/i);
    const roughFile = findFile(/rough/i);
    const colorFile = findFile(/color|albedo|rgb|plate/i) || files.find((f) => f !== depthFile && f !== normFile && f !== roughFile);
    if (!colorFile) return;

    setLoading(true, 'Building custom dropped 3D stage…');
    try {
      const readUrl = (f) => (f ? URL.createObjectURL(f) : null);
      const urls = [colorFile, depthFile, normFile, roughFile].map(readUrl);
      const [cImg, dImg, nImg, rImg] = await Promise.all(urls.map((u) => (u ? loadImage(u) : Promise.resolve(null))));
      urls.forEach((u) => u && URL.revokeObjectURL(u));
      const isRainbow = depthFile && /rainbow|nb3/i.test(depthFile.name);
      await mountStageMaps({
        colorImg: cImg,
        depthImg: dImg,
        normalsImg: nImg,
        roughnessImg: rImg,
        meta: {
          id: 'dropped',
          name: colorFile.name.replace(/\.[^.]+$/, ''),
          depthMode: isRainbow ? 'rainbow' : 'gray',
          fov: 40,
        },
        rigId: state.currentRigId,
      });
      showToast(`Loaded dropped plate: ${colorFile.name}`);
    } catch (err) {
      showToast(`Drop failed: ${err.message}`, 3500);
    } finally {
      setLoading(false);
    }
  });

  // Keyboard shortcuts
  window.addEventListener('keydown', (e) => {
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target?.tagName)) return;
    const k = e.key.toLowerCase();
    keysHeld.add(k);
    if (k === 'h') setCleanHud(!state.cleanHud);
    else if (k === 'g') { state.showGizmos = !state.showGizmos; syncGizmoVisibility(); }
    else if (k === 'b') setSplit(!state.splitOn);
    else if (k === 'c') setScope(!state.scopeOn);
    else if (k === 'r') resetCameraToStage();
    else if (k === 'p') $('btn-sway').click();
    else if (k === 'f') $('btn-pick-focus').click();
    else if (k === ' ') { e.preventDefault(); toggleDollyPlayback(); }
    else if (k >= '1' && k <= '9') {
      const idx = Number(k) - 1;
      if (state.sets[idx]) loadSetById(state.sets[idx].id);
    }
  });
  window.addEventListener('keyup', (e) => keysHeld.delete(e.key.toLowerCase()));

  // Gemini NB3 Modal wiring
  const modal = $('gemini-modal');
  const openModal = async () => {
    modal.classList.remove('hidden');
    $('gemini-progress').classList.add('hidden');
    state.geminiProxy = await checkGeminiProxy();
    const banner = $('gemini-status-banner');
    if (state.geminiProxy.proxy && state.geminiProxy.hasServerKey) {
      banner.textContent = `Local Vite proxy connected · Server GEMINI_API_KEY detected (${state.geminiProxy.model})`;
    } else if (state.geminiProxy.proxy) {
      banner.textContent = `Local Vite proxy ready · Paste your Google Gemini API key below (direct v1beta/interactions, zero fal.ai)`;
    } else {
      banner.textContent = `Direct browser mode · Paste your Google Gemini API key below (direct v1beta/interactions, zero fal.ai)`;
    }
  };
  $('btn-open-gemini').onclick = openModal;
  $('btn-close-gemini').onclick = () => modal.classList.add('hidden');
  $('btn-cancel-gemini').onclick = () => modal.classList.add('hidden');

  $('btn-run-gemini').onclick = async () => {
    const apiKey = $('in-gemini-key').value.trim();
    const setName = $('in-set-name').value.trim() || 'Gemini Custom Stage';
    const prompt = $('in-set-prompt').value.trim();
    const file = $('in-upload-plate').files?.[0] || null;
    if (!prompt && !file) {
      showToast('Enter a scene prompt or upload a reference plate');
      return;
    }
    if (!apiKey && !state.geminiProxy.hasServerKey) {
      showToast('Provide a Google Gemini API key (or start Vite with GEMINI_API_KEY)');
      return;
    }

    const prog = $('gemini-progress');
    prog.classList.remove('hidden');
    prog.textContent = 'Starting Gemini Nano Banana 3 pipeline…';
    $('btn-run-gemini').disabled = true;

    try {
      let sourceDataUrl = null;
      if (file) {
        sourceDataUrl = await new Promise((res, rej) => {
          const fr = new FileReader();
          fr.onload = () => res(fr.result);
          fr.onerror = rej;
          fr.readAsDataURL(file);
        });
      }
      const maps = await generateCinemaSet({
        prompt,
        sourceDataUrl,
        apiKey,
        useProxy: state.geminiProxy.proxy,
        onProgress: (msg) => { prog.textContent = msg; },
      });

      prog.textContent = 'Building 3D stage & FloatType G-buffers…';
      const [cImg, dImg, nImg] = await Promise.all([
        loadImage(maps.color),
        loadImage(maps.depth),
        loadImage(maps.normals),
      ]);

      let savedEntry = null;
      if (state.geminiProxy.proxy) {
        try {
          const r = await fetch('/api/save-set', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              name: setName,
              description: prompt || 'Uploaded plate relit via Gemini NB3',
              depthMode: 'rainbow',
              fov: 40,
              images: maps,
            }),
          });
          if (r.ok) {
            const j = await r.json();
            savedEntry = j.entry;
          }
        } catch {}
      }

      const meta = savedEntry || {
        id: `custom-${Date.now()}`,
        name: setName,
        description: prompt || 'Gemini NB3 Generated Set',
        defaultRig: 'golden',
        depthMode: 'rainbow',
        fov: 40,
      };
      if (!state.sets.some((s) => s.id === meta.id)) state.sets.push(meta);
      state.currentSetId = meta.id;

      await mountStageMaps({
        colorImg: cImg,
        depthImg: dImg,
        normalsImg: nImg,
        roughnessImg: null,
        meta,
        rigId: meta.defaultRig,
      });

      modal.classList.add('hidden');
      showToast(`Stage ready: ${meta.name}`);
    } catch (err) {
      prog.textContent = `Error: ${err.message}`;
    } finally {
      $('btn-run-gemini').disabled = false;
    }
  };
}

// ---- State Setters (shared by UI + automation API) ----
function setViewMode(mode) {
  state.viewMode = Math.max(0, Math.min(5, mode));
  document.querySelectorAll('#buffer-seg button').forEach((b) => {
    b.classList.toggle('active', Number(b.dataset.view) === state.viewMode);
  });
}

function setSplit(on, x = state.splitX) {
  state.splitOn = Boolean(on);
  state.splitX = THREE.MathUtils.clamp(x, 0.04, 0.96);
  $('btn-split').classList.toggle('active', state.splitOn);
  $('split-overlay').classList.toggle('hidden', !state.splitOn);
  $('split-handle').style.left = `${state.splitX * 100}%`;
}

function setScope(on) {
  state.scopeOn = Boolean(on);
  $('btn-scope').classList.toggle('active', state.scopeOn);
}

function setCleanHud(on) {
  state.cleanHud = Boolean(on);
  document.body.classList.toggle('clean-hud', state.cleanHud);
  $('btn-hud').classList.toggle('active', state.cleanHud);
  $('btn-restore-hud').classList.toggle('hidden', !state.cleanHud);
  syncGizmoVisibility();
}

// ---- Resize Handler ----
function onResize() {
  const w = window.innerWidth;
  const h = window.innerHeight;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setPixelRatio(dpr);
  renderer.setSize(w, h, false);
  post.setSize(Math.max(2, Math.floor(w * dpr)), Math.max(2, Math.floor(h * dpr)));
}
window.addEventListener('resize', onResize);

// ---- Main Animation Loop ----
let lastT = performance.now();
let fpsAcc = 0, fpsFrames = 0;
let loopPaused = false;

function animate(now) {
  requestAnimationFrame(animate);
  if (loopPaused) {
    lastT = now;
    return;
  }
  const dt = Math.min(0.05, (now - lastT) * 0.001);
  lastT = now;

  // Smooth prime lens FOV & rack-focus glide
  if (Math.abs(camera.fov - state.targetFov) > 0.03) {
    camera.fov = THREE.MathUtils.lerp(camera.fov, state.targetFov, Math.min(1, dt * 8));
    camera.updateProjectionMatrix();
  }
  if (Math.abs(state.focusDist - state.targetFocusDist) > 0.008) {
    state.focusDist = THREE.MathUtils.lerp(state.focusDist, state.targetFocusDist, Math.min(1, dt * 7.5));
    $('sl-focus').value = String(state.focusDist.toFixed(1));
    $('val-focus').textContent = `${state.focusDist.toFixed(1)}m`;
    updateCameraSlate();
  }

  // Optional subtle WASD / QE cinema dolly trucking
  if (!state.playingDolly && keysHeld.size > 0) {
    const speed = (currentStage?.bounds?.sceneScale || 5.0) * 0.25 * dt;
    const fwd = new THREE.Vector3();
    camera.getWorldDirection(fwd);
    const right = new THREE.Vector3().crossVectors(fwd, camera.up).normalize();
    const move = new THREE.Vector3();
    if (keysHeld.has('w')) move.addScaledVector(fwd, speed);
    if (keysHeld.has('s')) move.addScaledVector(fwd, -speed);
    if (keysHeld.has('d')) move.addScaledVector(right, speed);
    if (keysHeld.has('a')) move.addScaledVector(right, -speed);
    if (keysHeld.has('e')) move.y += speed;
    if (keysHeld.has('q')) move.y -= speed;
    if (move.lengthSq() > 0) {
      camera.position.add(move);
    }
  }

  if (state.playingDolly) {
    stepDolly(dt);
  } else if (state.parallaxSway && !swayUserInteracting && keysHeld.size === 0 && currentStage) {
    swayPhase += dt * 0.58;
    const pivotZ = currentStage.bounds.heroPivot || 3.8;
    const tx = Math.sin(swayPhase) * 0.34;
    const ty = Math.sin(swayPhase * 1.45) * 0.10;
    const tz = -0.18 + Math.cos(swayPhase * 0.72) * 0.22;
    camera.position.lerp(new THREE.Vector3(tx, ty, tz), Math.min(1, dt * 3.5));
    orbit.target.lerp(new THREE.Vector3(0, 0, -pivotZ), Math.min(1, dt * 3.5));
    orbit.update();
  } else {
    orbit.update();
  }

  renderFrame(now * 0.001);

  fpsAcc += dt;
  fpsFrames++;
  if (fpsAcc >= 0.45) {
    const fps = Math.round(fpsFrames / fpsAcc);
    $('fps-badge').textContent = `${fps} FPS`;
    fpsAcc = 0;
    fpsFrames = 0;
  }
}

// ---- Deterministic Automation / Showcase API (`window.__stage`) ----
window.__stage = {
  ready: false,
  get sets() { return state.sets; },
  get state() { return state; },
  pauseLoop(p = true) {
    loopPaused = Boolean(p);
  },
  setSway(on) {
    state.parallaxSway = Boolean(on);
    $('btn-sway')?.classList.toggle('active', state.parallaxSway);
  },
  async loadSet(id) {
    await loadSetById(id);
    if (!loopPaused) renderFrame(performance.now() * 0.001);
  },
  applyRig(rigId) {
    applyRig(rigId, true);
    if (!loopPaused) renderFrame(performance.now() * 0.001);
  },
  setViewMode(m) {
    setViewMode(m);
    if (!loopPaused) renderFrame(performance.now() * 0.001);
  },
  setSplit(on, x = 0.5) {
    setSplit(on, x);
    if (!loopPaused) renderFrame(performance.now() * 0.001);
  },
  setScope(on) {
    setScope(on);
    if (!loopPaused) renderFrame(performance.now() * 0.001);
  },
  setClean(on) {
    setCleanHud(on);
    if (on) $('btn-restore-hud').classList.add('hidden');
    if (!loopPaused) renderFrame(performance.now() * 0.001);
  },
  setHud(show) {
    setCleanHud(!show);
    if (!show) $('btn-restore-hud').classList.add('hidden');
    if (!loopPaused) renderFrame(performance.now() * 0.001);
  },
  showGizmos(on) {
    state.showGizmos = Boolean(on);
    syncGizmoVisibility();
    if (!loopPaused) renderFrame(performance.now() * 0.001);
  },
  setInspector(open, tabName) {
    state.inspectorOpen = Boolean(open);
    document.body.classList.toggle('inspector-open', state.inspectorOpen);
    $('btn-toggle-inspector').classList.toggle('active', state.inspectorOpen);
    if (tabName) {
      document.querySelectorAll('.insp-tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === tabName));
      document.querySelectorAll('.insp-pane').forEach((p) => p.classList.toggle('active', p.dataset.pane === tabName));
    }
    if (!loopPaused) renderFrame(performance.now() * 0.001);
  },
  setLens(lensId) {
    const l = PRIME_LENSES.find((p) => p.id === String(lensId));
    if (!l) return;
    state.lensId = l.id;
    state.targetFov = l.fov;
    camera.fov = l.fov;
    camera.updateProjectionMatrix();
    syncLensUI();
    updateCameraSlate();
    if (!loopPaused) renderFrame(performance.now() * 0.001);
  },
  setOptics(patch = {}) {
    for (const k of ['aperture', 'focusDist', 'lut', 'exposure', 'bloom', 'anamorphic', 'grain', 'vignette']) {
      if (patch[k] !== undefined) state[k] = patch[k];
    }
    if (patch.focusDist !== undefined) state.targetFocusDist = patch.focusDist;
    syncAllControlsUI();
    updateCameraSlate();
    if (!loopPaused) renderFrame(performance.now() * 0.001);
  },
  setRt(patch = {}) {
    for (const k of ['rtEnabled', 'rtQuality', 'rtAo', 'rtGi', 'rtRefl', 'roughBias', 'softShadow', 'volumetric', 'ambient', 'plateBlend']) {
      if (patch[k] !== undefined) state[k] = patch[k];
    }
    syncAllControlsUI();
    updateCameraSlate();
    if (!loopPaused) renderFrame(performance.now() * 0.001);
  },
  setLight(idx, patch = {}) {
    const l = state.lights[idx];
    if (!l) return;
    if (patch.pos) l.pos.set(patch.pos[0], patch.pos[1], patch.pos[2]);
    if (patch.aim) l.aim.set(patch.aim[0], patch.aim[1], patch.aim[2]).normalize();
    if (patch.aimAt) l.aim.set(patch.aimAt[0], patch.aimAt[1], patch.aimAt[2]).sub(l.pos).normalize();
    for (const k of ['color', 'kelvin', 'useKelvin', 'intensity', 'range', 'gobo', 'goboScale']) {
      if (patch[k] !== undefined) l[k] = patch[k];
    }
    updateLightGizmoVisual(l);
    renderLightList();
    if (idx === state.selectedLightIdx) syncLightEditorUI();
  },
  selectLight(idx) {
    selectLight(idx);
  },
  setCam(pos, target, fov) {
    camera.position.set(pos[0], pos[1], pos[2]);
    orbit.target.set(target[0], target[1], target[2]);
    if (fov != null) {
      camera.fov = fov;
      state.targetFov = fov;
      camera.updateProjectionMatrix();
    }
    camera.lookAt(orbit.target);
    orbit.update();
  },
  resetCam() {
    resetCameraToStage();
    renderFrame(performance.now() * 0.001);
  },
  getBounds() {
    return currentStage?.bounds || null;
  },
  renderNow(t = 0) {
    renderFrame(t);
  },
};

// ---- Bootstrap ----
async function boot() {
  initStaticControls();
  setLoading(true, 'Loading cinema stages…');
  try {
    const res = await fetch('./sets/manifest.json');
    const data = await res.json();
    state.sets = data.sets || [];
    updateSetPillsUI();
    if (state.sets.length > 0) {
      await loadSetById(state.sets[0].id);
    }
    window.__stage.ready = true;
    requestAnimationFrame(animate);
  } catch (err) {
    console.error(err);
    showToast(`Bootstrap error: ${err.message}`, 5000);
    setLoading(false);
  }
}

boot();
