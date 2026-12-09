// 100% original LuminaStage Linear HalfFloat HDR Cinema Optics Pipeline:
//  - True Metric Optical Depth-of-Field Bokeh (16-tap Vogel golden-angle bokeh disk)
//  - Thresholded Separable Gaussian HDR Bloom + Horizontal Anamorphic Streak Flare
//  - 5 Cinema Film LUTs (ACES, Kodak 2383, Teal & Orange, Noir Silver B&W, Nordic Winter)
//  - Subtle Chromatic Aberration, 35mm Film Grain, Vignette, 2.39:1 Letterbox, A/B Split Divider

import * as THREE from 'three';

const FULLSCREEN_VERT = /* glsl */`
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

// Pass 1: Optical Bokeh Depth-of-Field using true metric depth stored in scene .a channel
const DOF_FRAG = /* glsl */`
  precision highp float;
  uniform sampler2D uScene;
  uniform vec2 uTexel;
  uniform float uFocusDist;
  uniform float uAperture;   // 0 = f/16 sharp, 1 = f/1.4 shallow cinema bokeh
  uniform float uSplitOn;
  uniform float uSplitX;
  varying vec2 vUv;

  const float GOLDEN_ANGLE = 2.39996323;

  void main() {
    vec4 center = texture2D(uScene, vUv);
    if (uAperture < 0.015 || (uSplitOn > 0.5 && vUv.x < uSplitX)) {
      gl_FragColor = center;
      return;
    }
    float z0 = max(center.a, 0.1);
    float coc0 = clamp(abs(z0 - uFocusDist) / max(z0, 0.4) * uAperture * 12.0, 0.0, 9.5);
    if (coc0 < 0.35) {
      gl_FragColor = center;
      return;
    }

    vec3 acc = center.rgb;
    float wSum = 1.0;
    for (int i = 1; i <= 16; i++) {
      float fi = float(i);
      float r = sqrt(fi / 16.0) * coc0;
      float ang = fi * GOLDEN_ANGLE;
      vec2 off = vec2(cos(ang), sin(ang)) * r * uTexel;
      vec4 s = texture2D(uScene, clamp(vUv + off, vec2(0.001), vec2(0.999)));
      float zs = max(s.a, 0.1);
      float cocS = clamp(abs(zs - uFocusDist) / max(zs, 0.4) * uAperture * 12.0, 0.0, 9.5);
      // Prevent sharp foreground edges bleeding into background bokeh
      float w = (zs >= z0 - 0.15) ? 1.0 : smoothstep(0.2, 2.5, cocS);
      // Natural cinema bokeh highlight emphasis
      float hiBoost = 1.0 + 0.35 * max(max(s.r, s.g), s.b);
      acc += s.rgb * w * hiBoost;
      wSum += w * hiBoost;
    }
    gl_FragColor = vec4(acc / wSum, center.a);
  }
`;

// Pass 2: HDR Bloom Threshold Prefilter
const PREFILTER_FRAG = /* glsl */`
  precision highp float;
  uniform sampler2D uTex;
  uniform float uThreshold;
  uniform float uKnee;
  varying vec2 vUv;
  void main() {
    vec3 c = texture2D(uTex, vUv).rgb;
    float br = max(c.r, max(c.g, c.b));
    float soft = clamp(br - uThreshold + uKnee, 0.0, 2.0 * uKnee);
    soft = (soft * soft) / max(4.0 * uKnee, 1e-4);
    float contrib = max(soft, br - uThreshold) / max(br, 1e-4);
    gl_FragColor = vec4(c * max(contrib, 0.0), 1.0);
  }
`;

// Pass 3: Separable 9-Tap Gaussian Blur (also supports wide horizontal Anamorphic Streak!)
const BLUR_FRAG = /* glsl */`
  precision highp float;
  uniform sampler2D uTex;
  uniform vec2 uStep;
  varying vec2 vUv;
  void main() {
    vec3 s = texture2D(uTex, vUv).rgb * 0.22702703;
    s += (texture2D(uTex, vUv + uStep * 1.38461538).rgb + texture2D(uTex, vUv - uStep * 1.38461538).rgb) * 0.31621622;
    s += (texture2D(uTex, vUv + uStep * 3.23076923).rgb + texture2D(uTex, vUv - uStep * 3.23076923).rgb) * 0.07027027;
    gl_FragColor = vec4(s, 1.0);
  }
`;

// Pass 4: Final Cinema Color Science Composite (LUTs, Anamorphic Flare, Grain, Chromatic Aberration, 2.39:1 Letterbox)
const COMPOSITE_FRAG = /* glsl */`
  precision highp float;
  uniform sampler2D uScene;
  uniform sampler2D uBloom;
  uniform sampler2D uStreak;
  uniform float uExposure;
  uniform float uBloomStr;
  uniform float uAnamorphic;
  uniform int uLut;          // 0:ACES 1:Kodak2383 2:TealOrange 3:NoirBW 4:NordicWinter
  uniform float uGrain;
  uniform float uVignette;
  uniform float uLetterbox;  // 0 = 16:9 full, 1 = 2.39:1 CinemaScope bars
  uniform float uSplitOn;
  uniform float uSplitX;
  uniform float uRawPass;
  uniform float uTime;
  uniform vec2 uResolution;
  varying vec2 vUv;

  vec3 aces(vec3 x) {
    return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
  }

  float hash12(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }

  vec3 applyCinemaLut(vec3 c, int lut) {
    // Base ACES filmic shoulder
    vec3 t = aces(c);
    if (lut == 0) return t;
    float lum = dot(t, vec3(0.2126, 0.7152, 0.0722));
    if (lut == 1) {
      // Kodak 2383 Print: rich toe contrast, warm golden highlights, cool cyan-teal deep shadows
      vec3 s = pow(t, vec3(1.06, 1.02, 0.98));
      s += mix(vec3(-0.015, 0.008, 0.028), vec3(0.035, 0.014, -0.020), smoothstep(0.15, 0.80, lum));
      return clamp(mix(vec3(lum), s, 1.12), 0.0, 1.0);
    }
    if (lut == 2) {
      // Teal & Orange Blockbuster Grade
      vec3 sh = vec3(0.00, 0.14, 0.18);
      vec3 hi = vec3(0.24, 0.10, -0.08);
      vec3 graded = t + mix(sh, hi, smoothstep(0.18, 0.76, lum)) * 0.34;
      return clamp(mix(vec3(lum), graded, 1.16), 0.0, 1.0);
    }
    if (lut == 3) {
      // 1948 Noir Silver Gelatin B&W: rich shadow detail + punchy highlight rolloff
      float bw = smoothstep(0.01, 0.96, lum);
      bw = mix(bw, bw * bw * (3.0 - 2.0 * bw), 0.32);
      return clamp(vec3(bw) * vec3(0.98, 0.99, 1.03), 0.0, 1.0);
    }
    // 4: Nordic Winter Cold (crisp sapphire shadows, clean icy whites, warm ember retention)
    vec3 cold = t * vec3(0.92, 0.97, 1.08);
    cold += vec3(-0.01, 0.012, 0.035) * (1.0 - smoothstep(0.2, 0.85, lum));
    return clamp(cold, 0.0, 1.0);
  }

  void main() {
    // 2.39:1 CinemaScope letterbox bars
    if (uLetterbox > 0.5) {
      float aspect = uResolution.x / max(uResolution.y, 1.0);
      float targetH = aspect / 2.39;
      float bar = max(0.0, (1.0 - targetH) * 0.5);
      if (vUv.y < bar || vUv.y > 1.0 - bar) {
        gl_FragColor = vec4(0.015, 0.016, 0.02, 1.0);
        return;
      }
    }

    // Subtle cinema lens corner chromatic aberration (only on RT side)
    vec2 fromC = vUv - 0.5;
    float edgeR = dot(fromC, fromC);
    bool isLeftSplit = uSplitOn > 0.5 && vUv.x < uSplitX;
    vec3 col;
    if (uRawPass > 0.5) {
      col = clamp(texture2D(uScene, vUv).rgb, 0.0, 1.0);
    } else if (!isLeftSplit) {
      vec2 ca = fromC * (0.0032 * edgeR);
      col.r = texture2D(uScene, vUv + ca).r;
      col.g = texture2D(uScene, vUv).g;
      col.b = texture2D(uScene, vUv - ca).b;
      vec3 bloom = texture2D(uBloom, vUv).rgb;
      vec3 streak = texture2D(uStreak, vUv).rgb * vec3(0.75, 0.92, 1.25);
      col += bloom * uBloomStr + streak * (uAnamorphic * 0.42);
      col *= uExposure;
      col = applyCinemaLut(col, uLut);
      // Subtle optical vignette
      col *= 1.0 - uVignette * edgeR * 1.15;
      // Organic 35mm film grain (stronger in midtones)
      if (uGrain > 0.005) {
        float g = hash12(gl_FragCoord.xy + fract(uTime * 17.3) * 500.0) - 0.5;
        col += g * uGrain * 0.095;
      }
    } else {
      // Unlit plate side: clean neutral display (no bloom/LUT distortion so A/B comparison is 100% honest!)
      col = clamp(texture2D(uScene, vUv).rgb, 0.0, 1.0);
    }

    // Encode linear -> sRGB
    col = pow(max(col, vec3(0.0)), vec3(1.0 / 2.2));

    // Crisp vertical A/B split divider line
    if (uSplitOn > 0.5) {
      float dxPx = abs(vUv.x - uSplitX) * uResolution.x;
      if (dxPx < 1.25) col = mix(col, vec3(0.98, 0.72, 0.20), 0.95);
    }

    gl_FragColor = vec4(col, 1.0);
  }
`;

export function createCinemaPost(renderer, width, height) {
  const mkRT = (w, h, type = THREE.HalfFloatType) => new THREE.WebGLRenderTarget(
    Math.max(2, w), Math.max(2, h), {
      type,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      format: THREE.RGBAFormat,
      depthBuffer: false,
      stencilBuffer: false,
    }
  );

  const sceneRT = new THREE.WebGLRenderTarget(Math.max(2, width), Math.max(2, height), {
    type: THREE.HalfFloatType,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    format: THREE.RGBAFormat,
    depthBuffer: true,
    stencilBuffer: false,
  });
  const dofRT = mkRT(width, height);
  const bloomA = mkRT(width >> 1, height >> 1);
  const bloomB = mkRT(width >> 1, height >> 1);
  const streakA = mkRT(width >> 2, height >> 2);
  const streakB = mkRT(width >> 2, height >> 2);

  const quadGeo = new THREE.PlaneGeometry(2, 2);
  const orthoCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const quadScene = new THREE.Scene();
  const quadMesh = new THREE.Mesh(quadGeo, null);
  quadMesh.frustumCulled = false;
  quadScene.add(quadMesh);

  const dofMat = new THREE.ShaderMaterial({
    vertexShader: FULLSCREEN_VERT, fragmentShader: DOF_FRAG, depthTest: false, depthWrite: false,
    uniforms: {
      uScene: { value: sceneRT.texture },
      uTexel: { value: new THREE.Vector2(1 / width, 1 / height) },
      uFocusDist: { value: 4.5 },
      uAperture: { value: 0.0 },
      uSplitOn: { value: 0 },
      uSplitX: { value: 0.5 },
    },
  });

  const prefilterMat = new THREE.ShaderMaterial({
    vertexShader: FULLSCREEN_VERT, fragmentShader: PREFILTER_FRAG, depthTest: false, depthWrite: false,
    uniforms: {
      uTex: { value: dofRT.texture },
      uThreshold: { value: 1.02 },
      uKnee: { value: 0.42 },
    },
  });

  const blurMat = new THREE.ShaderMaterial({
    vertexShader: FULLSCREEN_VERT, fragmentShader: BLUR_FRAG, depthTest: false, depthWrite: false,
    uniforms: { uTex: { value: null }, uStep: { value: new THREE.Vector2() } },
  });

  const compMat = new THREE.ShaderMaterial({
    vertexShader: FULLSCREEN_VERT, fragmentShader: COMPOSITE_FRAG, depthTest: false, depthWrite: false,
    uniforms: {
      uScene: { value: dofRT.texture },
      uBloom: { value: bloomA.texture },
      uStreak: { value: streakA.texture },
      uExposure: { value: 1.12 },
      uBloomStr: { value: 0.45 },
      uAnamorphic: { value: 0.30 },
      uLut: { value: 0 },
      uGrain: { value: 0.10 },
      uVignette: { value: 0.24 },
      uLetterbox: { value: 0.0 },
      uSplitOn: { value: 0.0 },
      uSplitX: { value: 0.5 },
      uRawPass: { value: 0.0 },
      uTime: { value: 0.0 },
      uResolution: { value: new THREE.Vector2(width, height) },
    },
  });

  let curW = width, curH = height;

  function setSize(w, h) {
    curW = Math.max(2, w); curH = Math.max(2, h);
    sceneRT.setSize(curW, curH);
    dofRT.setSize(curW, curH);
    bloomA.setSize(Math.max(2, curW >> 1), Math.max(2, curH >> 1));
    bloomB.setSize(Math.max(2, curW >> 1), Math.max(2, curH >> 1));
    streakA.setSize(Math.max(2, curW >> 2), Math.max(2, curH >> 2));
    streakB.setSize(Math.max(2, curW >> 2), Math.max(2, curH >> 2));
    dofMat.uniforms.uTexel.value.set(1 / curW, 1 / curH);
    compMat.uniforms.uResolution.value.set(curW, curH);
  }

  function runPass(mat, target) {
    quadMesh.material = mat;
    renderer.setRenderTarget(target);
    renderer.render(quadScene, orthoCam);
  }

  function render(scene, camera, opts) {
    // 1. Render 3D stage to linear HalfFloat HDR + metric depth (.a)
    renderer.setRenderTarget(sceneRT);
    renderer.clear();
    renderer.render(scene, camera);

    // 2. Optical Bokeh Depth-of-Field
    dofMat.uniforms.uScene.value = sceneRT.texture;
    dofMat.uniforms.uFocusDist.value = opts.focusDist;
    dofMat.uniforms.uAperture.value = opts.aperture;
    dofMat.uniforms.uSplitOn.value = opts.splitOn ? 1 : 0;
    dofMat.uniforms.uSplitX.value = opts.splitX;
    runPass(dofMat, dofRT);

    // 3. HDR Bloom (2-pass separable Gaussian)
    const bw = bloomA.width, bh = bloomA.height;
    prefilterMat.uniforms.uTex.value = dofRT.texture;
    runPass(prefilterMat, bloomA);
    for (let i = 0; i < 2; i++) {
      const sp = i === 0 ? 1.0 : 2.1;
      blurMat.uniforms.uTex.value = bloomA.texture;
      blurMat.uniforms.uStep.value.set(sp / bw, 0);
      runPass(blurMat, bloomB);
      blurMat.uniforms.uTex.value = bloomB.texture;
      blurMat.uniforms.uStep.value.set(0, sp / bh);
      runPass(blurMat, bloomA);
    }

    // 4. Anamorphic Horizontal Streak Flare (wide horizontal-only blur!)
    if (opts.anamorphic > 0.01) {
      const sw = streakA.width;
      prefilterMat.uniforms.uTex.value = dofRT.texture;
      runPass(prefilterMat, streakA);
      for (let i = 0; i < 3; i++) {
        const sp = 2.0 + i * 2.8;
        blurMat.uniforms.uTex.value = streakA.texture;
        blurMat.uniforms.uStep.value.set(sp / sw, 0);
        runPass(blurMat, streakB);
        blurMat.uniforms.uTex.value = streakB.texture;
        blurMat.uniforms.uStep.value.set((sp * 1.4) / sw, 0);
        runPass(blurMat, streakA);
      }
    }

    // 5. Final Cinema Composite -> Screen
    compMat.uniforms.uScene.value = dofRT.texture;
    compMat.uniforms.uBloom.value = bloomA.texture;
    compMat.uniforms.uStreak.value = streakA.texture;
    compMat.uniforms.uExposure.value = opts.exposure;
    compMat.uniforms.uBloomStr.value = opts.bloom;
    compMat.uniforms.uAnamorphic.value = opts.anamorphic;
    compMat.uniforms.uLut.value = opts.lut;
    compMat.uniforms.uGrain.value = opts.grain;
    compMat.uniforms.uVignette.value = opts.vignette;
    compMat.uniforms.uLetterbox.value = opts.letterbox ? 1 : 0;
    compMat.uniforms.uSplitOn.value = opts.splitOn ? 1 : 0;
    compMat.uniforms.uSplitX.value = opts.splitX;
    compMat.uniforms.uRawPass.value = opts.rawPass ? 1 : 0;
    compMat.uniforms.uTime.value = opts.time;
    runPass(compMat, null);
  }

  return { setSize, render };
}
