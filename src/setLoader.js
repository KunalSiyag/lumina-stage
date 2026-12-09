// 100% original LuminaStage 2-Layer LDI (Layered Depth Image) 3D Reconstruction Engine.
// Layer 1: High-resolution silhouette-trimmed hero 3D mesh (zero rubber-sheet stretching on parallax).
// Layer 2: Depth-dilated background disocclusion fill mesh + textures (zero black holes or cracks even on wide 3D swoops!).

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
  if (mx < 0.06) return 0.45;
  if (mn > 0.88) return 22.0;
  let h = 0;
  if (d > 1e-4) {
    if (mx === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) / 6;
    else if (mx === gn) h = ((bn - rn) / d + 2) / 6;
    else h = ((rn - gn) / d + 4) / 6;
  }
  const u = Math.max(0, Math.min(1, h / 0.88));
  const desatFar = mx > 0.65 && d < 0.35 ? (1 - d / 0.35) * 0.25 : 0;
  const t = Math.min(1, u * 0.85 + desatFar);
  return 0.75 + 17.5 * Math.pow(t, 2.0);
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
    for (let i = 0; i < n; i++) {
      const o = i * 4;
      const lum = (depthRgba[o] * 0.299 + depthRgba[o + 1] * 0.587 + depthRgba[o + 2] * 0.114) / 255;
      zArr[i] = zMin + (1.0 - lum) * span;
    }
  }
  return zArr;
}

// Camera-ray oriented surface normals from depth if no normal map is provided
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
      const c = P(x, y);
      const l = P(x - 1, y), r = P(x + 1, y);
      const u = P(x, y - 1), d = P(x, y + 1);
      const dx = [r[0] - l[0], r[1] - l[1], r[2] - l[2]];
      const dy = [u[0] - d[0], u[1] - d[1], u[2] - d[2]];
      let nx = dx[1] * dy[2] - dx[2] * dy[1];
      let ny = dx[2] * dy[0] - dx[0] * dy[2];
      let nz = dx[0] * dy[1] - dx[1] * dy[0];
      const len = Math.hypot(nx, ny, nz) || 1;
      nx /= len; ny /= len; nz /= len;
      if (-(nx * c[0] + ny * c[1] + nz * c[2]) < 0) {
        nx = -nx; ny = -ny; nz = -nz;
      }
      const o = (y * w + x) * 4;
      out[o] = Math.round((nx * 0.5 + 0.5) * 255);
      out[o + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      out[o + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      out[o + 3] = 255;
    }
  }
  return out;
}

function synthesizeRoughness(normRgba, w, h) {
  const out = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const o = i * 4;
    const ny = (normRgba[o + 1] / 255) * 2 - 1;
    let r = 0.58;
    if (ny > 0.62) r = 0.16;
    else if (ny < -0.5) r = 0.85;
    const v = Math.round(r * 255);
    out[o] = v; out[o + 1] = v; out[o + 2] = v; out[o + 3] = 255;
  }
  return out;
}

function makeCanvasTex(rgba, w, h) {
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
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

// Build Layer 2 (Background Disocclusion Fill) via depth-aware morphological dilation:
// Extends background walls/floors ~36 HD pixels inward behind foreground silhouettes so wide 3D orbit/dolly
// reveals cleanly extrapolated, dynamically relit background instead of black cracks or stretched rubber sheets!
function buildBackgroundLayer(zArr, colorRgba, normRgba, roughRgba, w, h, focalPx) {
  const bw = 320;
  const bh = Math.round(bw * (h / w));
  const bn = bw * bh;

  let zA = new Float32Array(bn);
  let cA = new Uint8ClampedArray(bn * 4);
  let nA = new Uint8ClampedArray(bn * 4);
  let rA = new Uint8ClampedArray(bn * 4);

  // Downsample source buffers to working LDI Layer-2 resolution
  for (let y = 0; y < bh; y++) {
    const sy = Math.min(h - 1, Math.round((y / (bh - 1)) * (h - 1)));
    for (let x = 0; x < bw; x++) {
      const sx = Math.min(w - 1, Math.round((x / (bw - 1)) * (w - 1)));
      const si = sy * w + sx;
      const di = y * bw + x;
      zA[di] = zArr[si];
      const so = si * 4, d0 = di * 4;
      cA[d0] = colorRgba[so]; cA[d0 + 1] = colorRgba[so + 1]; cA[d0 + 2] = colorRgba[so + 2]; cA[d0 + 3] = 255;
      nA[d0] = normRgba[so];  nA[d0 + 1] = normRgba[so + 1];  nA[d0 + 2] = normRgba[so + 2];  nA[d0 + 3] = 255;
      rA[d0] = roughRgba[so]; rA[d0 + 1] = roughRgba[so + 1]; rA[d0 + 2] = roughRgba[so + 2]; rA[d0 + 3] = 255;
    }
  }

  let zB = new Float32Array(zA);
  let cB = new Uint8ClampedArray(cA);
  let nB = new Uint8ClampedArray(nA);
  let rB = new Uint8ClampedArray(rA);

  // Track which pixels were filled by background dilation so we can gently blur only the disocclusion fill
  const filledMask = new Uint8Array(bn);
  const offs = [
    [-1, 0], [1, 0], [0, -1], [0, 1],
    [-1, -1], [1, -1], [-1, 1], [1, 1],
  ];
  // 8 passes of true-cliff-only background pull (1.15x threshold protects solid desks, rings & floors!)
  for (let pass = 0; pass < 8; pass++) {
    zB.set(zA);
    cB.set(cA);
    nB.set(nA);
    rB.set(rA);
    for (let y = 1; y < bh - 1; y++) {
      const row = y * bw;
      for (let x = 1; x < bw - 1; x++) {
        const i = row + x;
        const z0 = zA[i];
        let bestZ = z0 * 1.15;
        let bestIdx = -1;
        for (let k = 0; k < 8; k++) {
          const ni = (y + offs[k][1]) * bw + (x + offs[k][0]);
          const zn = zA[ni];
          if (zn > bestZ) {
            bestZ = zn;
            bestIdx = ni;
          }
        }
        if (bestIdx >= 0) {
          zB[i] = bestZ;
          filledMask[i] = 1;
          const do0 = i * 4, so0 = bestIdx * 4;
          cB[do0] = cA[so0]; cB[do0 + 1] = cA[so0 + 1]; cB[do0 + 2] = cA[so0 + 2];
          nB[do0] = nA[so0]; nB[do0 + 1] = nA[so0 + 1]; nB[do0 + 2] = nA[so0 + 2];
          rB[do0] = rA[so0]; rB[do0 + 1] = rA[so0 + 1]; rB[do0 + 2] = rA[so0 + 2];
        }
      }
    }
    [zA, zB] = [zB, zA];
    [cA, cB] = [cB, cA];
    [nA, nB] = [nB, nA];
    [rA, rB] = [rB, rA];
  }

  // Softly blend color & normals inside dilated fill regions (3 passes) for clean, bokeh-like disocclusion fill
  for (let sp = 0; sp < 3; sp++) {
    cB.set(cA);
    nB.set(nA);
    for (let y = 1; y < bh - 1; y++) {
      for (let x = 1; x < bw - 1; x++) {
        const i = y * bw + x;
        if (!filledMask[i]) continue;
        let cr = 0, cg = 0, cb = 0, nr = 0, ng = 0, nb = 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const o = ((y + dy) * bw + (x + dx)) * 4;
            cr += cA[o]; cg += cA[o + 1]; cb += cA[o + 2];
            nr += nA[o]; ng += nA[o + 1]; nb += nA[o + 2];
          }
        }
        const o0 = i * 4;
        cB[o0] = cr / 9; cB[o0 + 1] = cg / 9; cB[o0 + 2] = cb / 9;
        nB[o0] = nr / 9; nB[o0 + 1] = ng / 9; nB[o0 + 2] = nb / 9;
      }
    }
    [cA, cB] = [cB, cA];
    [nA, nB] = [nB, nA];
  }

  // Build watertight Layer-2 mesh pushed slightly behind Layer 1 so Layer 1 always wins depth test where solid
  const pos = new Float32Array(bn * 3);
  const uvs = new Float32Array(bn * 2);
  const nrm = new Float32Array(bn * 3);
  const cx = w * 0.5, cy = h * 0.5;

  for (let j = 0; j < bh; j++) {
    const py = (j / (bh - 1)) * (h - 1);
    const vUv = 1.0 - j / (bh - 1);
    for (let i = 0; i < bw; i++) {
      const px = (i / (bw - 1)) * (w - 1);
      const uUv = i / (bw - 1);
      const vi = j * bw + i;
      const z = zA[vi] * 1.018 + 0.04;
      pos[vi * 3] = ((px - cx) * z) / focalPx;
      pos[vi * 3 + 1] = (-(py - cy) * z) / focalPx;
      pos[vi * 3 + 2] = -z;
      uvs[vi * 2] = uUv;
      uvs[vi * 2 + 1] = vUv;

      const no = vi * 4;
      let nx = (nA[no] / 255) * 2 - 1;
      let ny = (nA[no + 1] / 255) * 2 - 1;
      let nz = (nA[no + 2] / 255) * 2 - 1;
      const nl = Math.hypot(nx, ny, nz) || 1;
      nrm[vi * 3] = nx / nl;
      nrm[vi * 3 + 1] = ny / nl;
      nrm[vi * 3 + 2] = nz / nl;
    }
  }

  const indices = new Uint32Array((bw - 1) * (bh - 1) * 6);
  let ptr = 0;
  for (let j = 0; j < bh - 1; j++) {
    for (let i = 0; i < bw - 1; i++) {
      const a = j * bw + i;
      const b = a + 1;
      const c = a + bw;
      const d = c + 1;
      indices[ptr++] = a; indices[ptr++] = c; indices[ptr++] = b;
      indices[ptr++] = b; indices[ptr++] = c; indices[ptr++] = d;
    }
  }

  const bgGeometry = new THREE.BufferGeometry();
  bgGeometry.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  bgGeometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  bgGeometry.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
  bgGeometry.setIndex(new THREE.BufferAttribute(indices, 1));
  bgGeometry.computeBoundingSphere();

  return {
    bgGeometry,
    bgColorTex: makeCanvasTex(cA, bw, bh),
    bgNormTex: makeCanvasTex(nA, bw, bh),
    bgRoughTex: makeCanvasTex(rA, bw, bh),
  };
}

export async function buildStageFromMaps({ colorImg, depthImg, normalsImg, roughnessImg, meta = {} }) {
  const w = Math.min(colorImg.naturalWidth || colorImg.width, 1280);
  const h = Math.round(w * ((colorImg.naturalHeight || colorImg.height) / (colorImg.naturalWidth || colorImg.width)));

  const colorPx = readPixels(colorImg, w, h);
  const depthPx = depthImg ? readPixels(depthImg, w, h) : null;
  const normPx = normalsImg ? readPixels(normalsImg, w, h) : null;
  const roughPx = roughnessImg ? readPixels(roughnessImg, w, h) : null;

  const vfovDeg = Number(meta.fov) || 45.0;
  const focalPx = (h * 0.5) / Math.tan(THREE.MathUtils.degToRad(vfovDeg * 0.5));

  const zArr = depthPx
    ? decodeDepthArray(depthPx.data, w, h, meta)
    : (() => {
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

  // Measure scene percentiles for camera pivot & interior studio light volume calibration
  const samples = [];
  for (let i = 0; i < zArr.length; i += 29) {
    const z = zArr[i];
    if (z > 0.2 && z < 60) samples.push(z);
  }
  samples.sort((a, b) => a - b);
  const zNear = samples[Math.floor(samples.length * 0.04)] || 1.3;
  const zHero = samples[Math.floor(samples.length * 0.36)] || 3.8;
  const zMed = samples[Math.floor(samples.length * 0.52)] || 5.2;
  const zFar = samples[Math.floor(samples.length * 0.96)] || 16.0;
  // Calibrate studio light rig scale to the architectural hero room volume (keeps lights inside the room, not behind distant mountains!)
  const heroPivot = Math.max(2.6, Math.min(zHero * 1.05, 4.6));
  const sceneScale = Math.max(2.8, Math.min(zMed * 0.78, 5.2));

  // Full-resolution FloatType GPU depth G-buffer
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

  const colorTex = makeCanvasTex(colorPx.data, w, h);
  const normTex = makeCanvasTex(normRgba, w, h);
  const roughTex = makeCanvasTex(roughRgba, w, h);

  // Layer 1: High-Resolution Silhouette-Trimmed 3D Hero Mesh (640x360)
  const gx = Math.min(640, w);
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

  // Hybrid silhouette-cliff + grazing-angle filter:
  // Keeps flat desks, pedestals, mirror floors & thin brass rings 100% watertight (ratio <= 1.045)
  // while cleanly excising BOTH sharp cliffs (ratio > 1.15) AND stretched guided-filter ramps (grazing + jump)!
  const keepTri = (i0, i1, i2) => {
    const z0 = vZ[i0], z1 = vZ[i1], z2 = vZ[i2];
    const minZ = Math.min(z0, z1, z2);
    const maxZ = Math.max(z0, z1, z2);
    const ratio = maxZ / Math.max(minZ, 0.05);
    if (ratio > 1.15) return false;
    if (ratio <= 1.045) return true;

    const ax = pos[i0 * 3], ay = pos[i0 * 3 + 1], az = pos[i0 * 3 + 2];
    const bx = pos[i1 * 3], by = pos[i1 * 3 + 1], bz = pos[i1 * 3 + 2];
    const cx0 = pos[i2 * 3], cy0 = pos[i2 * 3 + 1], cz = pos[i2 * 3 + 2];
    const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
    const e2x = cx0 - ax, e2y = cy0 - ay, e2z = cz - az;
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    const nLen = Math.hypot(nx, ny, nz);
    if (nLen < 1e-8) return false;
    const vx = -(ax + bx + cx0), vy = -(ay + by + cy0), vz = -(az + bz + cz);
    const vLen = Math.hypot(vx, vy, vz) || 1;
    const facing = Math.abs((nx * vx + ny * vy + nz * vz) / (nLen * vLen));
    return facing >= 0.085;
  };

  const indices = [];
  for (let j = 0; j < gy - 1; j++) {
    for (let i = 0; i < gx - 1; i++) {
      const a = j * gx + i;
      const b = a + 1;
      const c = a + gx;
      const d = c + 1;
      if (keepTri(a, c, b)) indices.push(a, c, b);
      if (keepTri(b, c, d)) indices.push(b, c, d);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geometry.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
  geometry.setIndex(indices);
  geometry.computeBoundingSphere();

  // Layer 2: Background Disocclusion Fill Layer
  const bg = buildBackgroundLayer(zArr, colorPx.data, normRgba, roughRgba, w, h, focalPx);

  return {
    geometry,
    bgGeometry: bg.bgGeometry,
    textures: {
      colorTex,
      depthTex,
      normTex,
      roughTex,
      bgColorTex: bg.bgColorTex,
      bgNormTex: bg.bgNormTex,
      bgRoughTex: bg.bgRoughTex,
    },
    dims: { w, h, focalPx, vfovDeg },
    bounds: { zNear, zHero, zMed, zFar, heroPivot, sceneScale },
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
