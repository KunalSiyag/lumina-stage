// 100% original LuminaStage 3D Set Reconstruction Engine.
// Decodes 24-bit metric depth (Blender Cycles sets), rainbow metric depth (Gemini NB3),
// or 8-bit grayscale depth into an adaptive discontinuity-trimmed 3D mesh + FloatType GPU G-buffers.

import * as THREE from 'three';

export function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Failed to load image: ${url}`));
    img.src = url;
  });
}

function readPixels(img, w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, w, h);
  return { canvas: c, data: ctx.getImageData(0, 0, w, h).data };
}

// Smooth HSV rainbow depth decoder for Gemini Nano Banana 3 metric depth maps
function decodeRainbowMeters(r, g, b) {
  const rn = r / 255, gn = g / 255, bn = b / 255;
  const mx = Math.max(rn, gn, bn), mn = Math.min(rn, gn, bn);
  const d = mx - mn;
  if (mx < 0.06) return 0.35;
  if (mn > 0.88) return 24.0;
  let h = 0;
  if (d > 1e-4) {
    if (mx === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) / 6;
    else if (mx === gn) h = ((bn - rn) / d + 2) / 6;
    else h = ((rn - gn) / d + 4) / 6;
  }
  // Map hue 0..0.85 (red->orange->yellow->green->cyan->blue->violet->magenta) onto metric curve
  const u = Math.max(0, Math.min(1, h / 0.88));
  const desatFar = mx > 0.65 && d < 0.35 ? (1 - d / 0.35) * 0.25 : 0;
  const t = Math.min(1, u * 0.85 + desatFar);
  return 0.6 + 18.0 * Math.pow(t, 2.05);
}

// Decode full-resolution metric depth grid (Float32Array in meters)
function decodeDepthArray(depthRgba, w, h, meta) {
  const n = w * h;
  const zArr = new Float32Array(n);
  const mode = meta.depthMode || (meta.zMin != null && meta.zMax != null ? 'rgb24' : 'gray');
  const zMin = meta.zMin ?? 1.2;
  const zMax = meta.zMax ?? 16.0;
  const span = Math.max(0.1, zMax - zMin);

  if (mode === 'rgb24') {
    for (let i = 0; i < n; i++) {
      const o = i * 4;
      const q = (depthRgba[o] << 16) | (depthRgba[o + 1] << 8) | depthRgba[o + 2];
      zArr[i] = zMin + (q / 16777215) * span;
    }
  } else if (mode === 'rainbow') {
    for (let i = 0; i < n; i++) {
      const o = i * 4;
      zArr[i] = decodeRainbowMeters(depthRgba[o], depthRgba[o + 1], depthRgba[o + 2]);
    }
  } else {
    // 8-bit grayscale (bright = near or dark = near -> default MiDaS/DepthAnything bright=near)
    for (let i = 0; i < n; i++) {
      const o = i * 4;
      const lum = (depthRgba[o] * 0.299 + depthRgba[o + 1] * 0.587 + depthRgba[o + 2] * 0.114) / 255;
      zArr[i] = zMin + (1.0 - lum) * span;
    }
  }
  return zArr;
}

// Reconstruct normals from depth gradients if no normal map is provided
function computeNormalsFromDepth(zArr, w, h, focalPx) {
  const out = new Uint8ClampedArray(w * h * 4);
  const cx = w * 0.5, cy = h * 0.5;
  const P = (x, y) => {
    const xi = Math.max(0, Math.min(w - 1, x));
    const yi = Math.max(0, Math.min(h - 1, y));
    const z = zArr[yi * w + xi];
    return [(xi - cx) * z / focalPx, -(yi - cy) * z / focalPx, -z];
  };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const l = P(x - 1, y), r = P(x + 1, y);
      const u = P(x, y - 1), d = P(x, y + 1);
      const dx = [r[0] - l[0], r[1] - l[1], r[2] - l[2]];
      const dy = [u[0] - d[0], u[1] - d[1], u[2] - d[2]];
      let nx = dx[1] * dy[2] - dx[2] * dy[1];
      let ny = dx[2] * dy[0] - dx[0] * dy[2];
      let nz = dx[0] * dy[1] - dx[1] * dy[0];
      const len = Math.hypot(nx, ny, nz) || 1;
      nx /= len; ny /= len; nz /= len;
      if (nz < 0) { nx = -nx; ny = -ny; nz = -nz; }
      const o = (y * w + x) * 4;
      out[o] = Math.round((nx * 0.5 + 0.5) * 255);
      out[o + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      out[o + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      out[o + 3] = 255;
    }
  }
  return out;
}

// Synthesize sensible per-pixel PBR roughness if no roughness map is supplied
function synthesizeRoughness(normRgba, w, h) {
  const out = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const o = i * 4;
    const ny = (normRgba[o + 1] / 255) * 2 - 1;
    // Upward floors slightly smoother, ceilings matte, walls satin-matte
    let r = 0.55;
    if (ny > 0.65) r = 0.22;
    else if (ny < -0.5) r = 0.85;
    const v = Math.round(r * 255);
    out[o] = v; out[o + 1] = v; out[o + 2] = v; out[o + 3] = 255;
  }
  return out;
}

function makeCanvasTex(rgba, w, h, srgb = false) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d');
  ctx.putImageData(new ImageData(new Uint8ClampedArray(rgba), w, h), 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.flipY = true;
  tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

export async function buildStageFromMaps({ colorImg, depthImg, normalsImg, roughnessImg, meta = {} }) {
  const w = Math.min(colorImg.naturalWidth || colorImg.width, 1280);
  const h = Math.round(w * ((colorImg.naturalHeight || colorImg.height) / (colorImg.naturalWidth || colorImg.width)));

  const colorPx = readPixels(colorImg, w, h);
  const depthPx = depthImg ? readPixels(depthImg, w, h) : null;
  const normPx = normalsImg ? readPixels(normalsImg, w, h) : null;
  const roughPx = roughnessImg ? readPixels(roughnessImg, w, h) : null;

  const vfovDeg = Number(meta.fov) || 38.0;
  const focalPx = (h * 0.5) / Math.tan(THREE.MathUtils.degToRad(vfovDeg * 0.5));

  const zArr = depthPx
    ? decodeDepthArray(depthPx.data, w, h, meta)
    : (() => {
        // Fallback gently recessed room depth if user drops a single photo without depth
        const a = new Float32Array(w * h);
        for (let y = 0; y < h; y++) {
          for (let x = 0; x < w; x++) {
            const dx = (x / w - 0.5) * 2, dy = (y / h - 0.5) * 2;
            a[y * w + x] = 5.5 - 1.6 * Math.min(1, Math.hypot(dx * 0.8, dy));
          }
        }
        return a;
      })();

  const normRgba = normPx ? normPx.data : computeNormalsFromDepth(zArr, w, h, focalPx);
  const roughRgba = roughPx ? roughPx.data : synthesizeRoughness(normRgba, w, h);

  // Measure scene median & bounds for camera framing and normalized light placement
  const samples = [];
  for (let i = 0; i < zArr.length; i += 29) {
    const z = zArr[i];
    if (z > 0.2 && z < 45) samples.push(z);
  }
  samples.sort((a, b) => a - b);
  const zNear = samples[Math.floor(samples.length * 0.04)] || 2.0;
  const zMed = samples[Math.floor(samples.length * 0.50)] || 5.0;
  const zFar = samples[Math.floor(samples.length * 0.96)] || 12.0;
  const sceneScale = Math.max(2.0, zMed);

  // Build full-resolution FloatType GPU depth texture (row 0 = bottom for WebGL UV flipY=false)
  const depthFloat = new Float32Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    const srcRow = (h - 1 - y) * w;
    const dstRow = y * w;
    for (let x = 0; x < w; x++) {
      const z = zArr[srcRow + x];
      const o = (dstRow + x) * 4;
      depthFloat[o] = z;
      depthFloat[o + 1] = z;
      depthFloat[o + 2] = z;
      depthFloat[o + 3] = 1.0;
    }
  }
  const depthTex = new THREE.DataTexture(depthFloat, w, h, THREE.RGBAFormat, THREE.FloatType);
  depthTex.minFilter = THREE.LinearFilter;
  depthTex.magFilter = THREE.LinearFilter;
  depthTex.wrapS = THREE.ClampToEdgeWrapping;
  depthTex.wrapT = THREE.ClampToEdgeWrapping;
  depthTex.flipY = false;
  depthTex.needsUpdate = true;

  const colorTex = makeCanvasTex(colorPx.data, w, h, false);
  const normTex = makeCanvasTex(normRgba, w, h, false);
  const roughTex = makeCanvasTex(roughRgba, w, h, false);

  // Build watertight high-resolution indexed surface mesh (cliff disocclusions handled cleanly in fragment shader)
  const gx = Math.min(576, w);
  const gy = Math.round(gx * (h / w));
  const vCount = gx * gy;
  const pos = new Float32Array(vCount * 3);
  const uvs = new Float32Array(vCount * 2);
  const nrm = new Float32Array(vCount * 3);
  const vZ = new Float32Array(vCount);

  const cx = w * 0.5, cy = h * 0.5;
  for (let j = 0; j < gy; j++) {
    const py = (j / (gy - 1)) * (h - 1);
    const iy = Math.round(py);
    const vUv = 1.0 - py / (h - 1);
    for (let i = 0; i < gx; i++) {
      const px = (i / (gx - 1)) * (w - 1);
      const ix = Math.round(px);
      const uUv = px / (w - 1);
      const srcIdx = iy * w + ix;
      const z = zArr[srcIdx];
      const vi = j * gx + i;

      pos[vi * 3] = ((px - cx) * z) / focalPx;
      pos[vi * 3 + 1] = (-(py - cy) * z) / focalPx;
      pos[vi * 3 + 2] = -z;
      vZ[vi] = z;

      uvs[vi * 2] = uUv;
      uvs[vi * 2 + 1] = vUv;

      const no = srcIdx * 4;
      let nx = (normRgba[no] / 255) * 2 - 1;
      let ny = (normRgba[no + 1] / 255) * 2 - 1;
      let nz = (normRgba[no + 2] / 255) * 2 - 1;
      const nl = Math.hypot(nx, ny, nz) || 1;
      nrm[vi * 3] = nx / nl;
      nrm[vi * 3 + 1] = ny / nl;
      nrm[vi * 3 + 2] = nz / nl;
    }
  }

  // Watertight indexed quad grid — zero hairline black cracks at silhouettes
  const indices = new Uint32Array((gx - 1) * (gy - 1) * 6);
  let ptr = 0;
  for (let j = 0; j < gy - 1; j++) {
    for (let i = 0; i < gx - 1; i++) {
      const a = j * gx + i;
      const b = a + 1;
      const c = a + gx;
      const d = c + 1;
      indices[ptr++] = a; indices[ptr++] = c; indices[ptr++] = b;
      indices[ptr++] = b; indices[ptr++] = c; indices[ptr++] = d;
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geometry.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  geometry.computeBoundingSphere();

  return {
    geometry,
    textures: { colorTex, depthTex, normTex, roughTex },
    dims: { w, h, focalPx, vfovDeg },
    bounds: { zNear, zMed, zFar, sceneScale },
  };
}

export async function exportStageGLB(geometry, colorTex, filename = 'lumina-stage-set.glb') {
  const { GLTFExporter } = await import('three/examples/jsm/exporters/GLTFExporter.js');
  const mat = new THREE.MeshStandardMaterial({ map: colorTex, roughness: 0.5, metalness: 0.0 });
  const exportMesh = new THREE.Mesh(geometry, mat);
  const exporter = new GLTFExporter();
  const glb = await exporter.parseAsync(exportMesh, { binary: true });
  mat.dispose();
  const blob = new Blob([glb], { type: 'model/gltf-binary' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
