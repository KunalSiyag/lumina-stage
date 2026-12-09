// 100% original LuminaStage WebGL2 Real-Time Ray-Tracing, Cinema Gobo Projection,
// Per-Pixel Roughness PBR, RTAO, Multi-Bounce RTGI & Volumetric Light Shafts Shader.
// Outputs linear HDR RGB + exact view-space metric depth in .a for downstream optical Bokeh DoF.

export const CINEMA_VERTEX_SHADER = /* glsl */`
  varying vec2 vUv;
  varying vec3 vWorldPos;
  varying vec3 vNorm;
  varying float vViewDepth;

  void main() {
    vUv = uv;
    vWorldPos = position;
    vNorm = normal;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vViewDepth = -mv.z;
    gl_Position = projectionMatrix * mv;
  }
`;

export const CINEMA_FRAGMENT_SHADER = /* glsl */`
  precision highp float;

  uniform sampler2D uColorTex;
  uniform sampler2D uDepthTex;
  uniform sampler2D uNormTex;
  uniform sampler2D uRoughTex;
  uniform vec2 uMapSize;
  uniform float uFocalPx;
  uniform float uSceneScale;
  uniform float uZMin;
  uniform float uZMax;

  // Dynamic 3-Point + Practical Studio Lighting (up to 6 lights)
  uniform int uLightCount;
  uniform vec3 uLightPos[6];
  uniform vec3 uLightAim[6];    // Unit aim direction for optical gobo projection
  uniform vec3 uLightCol[6];    // Pre-multiplied linear RGB * intensity
  uniform float uLightRange[6];
  uniform int uLightGobo[6];    // 0:None 1:Blinds 2:Mullions 3:Pine 4:Snoot 5:Grid
  uniform float uLightGoboScale[6];

  // Global Stage Lighting & Ray Tracing controls
  uniform float uAmbient;
  uniform float uPlateBlend;    // 0 = pure dynamic relight, 1 = blend original plate
  uniform float uRtEnabled;
  uniform int uRtQuality;       // 0:Fast 1:Studio 2:Cinema
  uniform float uRtAo;
  uniform float uRtGi;
  uniform float uRtRefl;
  uniform float uRoughBias;     // -0.35..+0.45 fine trim over per-pixel roughness map
  uniform float uSoftShadow;
  uniform float uVolumetric;

  // Viewport Inspector & Live A/B Split Wipe
  uniform int uViewMode;        // 0:Beauty RT, 1:Clay Relight, 2:Depth, 3:Normals, 4:Roughness
  uniform float uSplitOn;
  uniform float uSplitX;
  uniform vec2 uResolution;
  uniform float uTime;

  varying vec2 vUv;
  varying vec3 vWorldPos;
  varying vec3 vNorm;
  varying float vViewDepth;

  const float PI = 3.14159265359;

  vec3 srgbToLinear(vec3 c) {
    vec3 lo = c / 12.92;
    vec3 hi = pow(max((c + 0.055) / 1.055, vec3(0.0)), vec3(2.4));
    return mix(lo, hi, step(vec3(0.04045), c));
  }

  float rtLuma(vec3 c) {
    return dot(c, vec3(0.2126, 0.7152, 0.0722));
  }

  float ign(vec2 p) {
    return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
  }

  // Project 3D set-space coordinate (origin = original camera) into G-buffer UV (0..1, bottom=0)
  vec2 projectUV(vec3 S) {
    float zs = max(-S.z, 1e-4);
    float px = (S.x / zs) * uFocalPx + uMapSize.x * 0.5;
    float py = (S.y / zs) * uFocalPx + uMapSize.y * 0.5;
    return vec2(px / uMapSize.x, py / uMapSize.y);
  }

  vec3 sampleNorm(vec2 uv, vec3 fallback) {
    vec3 n = texture2D(uNormTex, uv).rgb * 2.0 - 1.0;
    float l = length(n);
    return l > 0.1 ? n / l : fallback;
  }

  void makeBasis(vec3 n, out vec3 t, out vec3 b) {
    vec3 up = abs(n.y) < 0.96 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
    t = normalize(cross(up, n));
    b = cross(n, t);
  }

  // ---- Cook-Torrance GGX PBR BRDF ----
  float D_GGX(float NdotH, float a) {
    float a2 = a * a;
    float d = NdotH * NdotH * (a2 - 1.0) + 1.0;
    return a2 / max(PI * d * d, 1e-5);
  }

  float G_Schlick(float NdotX, float k) {
    return NdotX / max(NdotX * (1.0 - k) + k, 1e-5);
  }

  vec3 F_Schlick(float cosT, vec3 F0) {
    return F0 + (1.0 - F0) * pow(clamp(1.0 - cosT, 0.0, 1.0), 5.0);
  }

  void evalPBR(vec3 N, vec3 V, vec3 L, vec3 albedo, vec3 rad, float rough, float metalHint, out vec3 dOut, out vec3 sOut) {
    float NdotL = max(dot(N, L), 0.0);
    if (NdotL <= 0.0) { dOut = vec3(0.0); sOut = vec3(0.0); return; }
    float NdotV = max(dot(N, V), 0.001);
    vec3 H = normalize(L + V);
    float NdotH = max(dot(N, H), 0.0);
    float HdotV = max(dot(H, V), 0.0);

    vec3 F0 = mix(vec3(0.04), albedo, metalHint);
    float a = max(rough * rough, 0.015);
    float k = ((rough + 1.0) * (rough + 1.0)) * 0.125;

    float D = D_GGX(NdotH, a);
    float G = G_Schlick(NdotV, k) * G_Schlick(NdotL, k);
    vec3 F = F_Schlick(HdotV, F0);

    vec3 spec = (D * G * F) / max(4.0 * NdotV * NdotL, 0.001);
    vec3 kD = (vec3(1.0) - F) * (1.0 - metalHint);
    dOut = kD * albedo * rad * NdotL * 1.15;
    sOut = spec * rad * NdotL * 1.30;
  }

  // ---- Real-Time Optical Cinema Gobo Projection ----
  float evalGobo(int gType, vec3 lightToFrag, vec3 aimDir, float scale) {
    if (gType == 0) return 1.0;
    float fwd = dot(lightToFrag, aimDir);
    if (fwd <= 0.05) return 0.0;
    vec3 T, B;
    makeBasis(aimDir, T, B);
    // Project onto virtual optical gobo gate plane at unit focal distance
    vec2 g = vec2(dot(lightToFrag, T), dot(lightToFrag, B)) / max(fwd, 0.18) * max(scale, 0.35);

    if (gType == 1) {
      // Venetian Blinds: crisp angled noir louver slats with optical edge softening
      float y = g.y * 9.5 + g.x * 1.15;
      float slat = smoothstep(-0.22, 0.08, sin(y * PI));
      float frame = smoothstep(1.35, 1.05, abs(g.x)) * smoothstep(1.15, 0.88, abs(g.y));
      return mix(0.06, 1.0, slat) * frame;
    }
    if (gType == 2) {
      // Architectural Window Mullions (2x3 paned casement frame)
      float bx = smoothstep(0.045, 0.085, abs(fract(g.x * 1.35 + 0.5) - 0.5));
      float by = smoothstep(0.045, 0.085, abs(fract(g.y * 1.25 + 0.5) - 0.5));
      float outer = smoothstep(1.18, 0.92, max(abs(g.x), abs(g.y) * 1.05));
      return bx * by * outer;
    }
    if (gType == 3) {
      // Organic Pine / Foliage Dappled Canopy
      float w1 = sin(g.x * 6.5 + sin(g.y * 5.0)) * cos(g.y * 6.2 - cos(g.x * 4.3));
      float w2 = sin((g.x * 11.0 - g.y * 9.0) * 0.9) * cos((g.x * 7.5 + g.y * 12.5) * 0.8);
      float mask = smoothstep(-0.35, 0.42, w1 * 0.65 + w2 * 0.35);
      float radial = smoothstep(1.55, 0.55, length(g));
      return mix(0.14, 1.0, mask) * radial;
    }
    if (gType == 4) {
      // Theatrical Circular Snoot Spotlight
      return smoothstep(0.92, 0.28, length(g));
    }
    // 5: Studio Softbox Egg-Crate Grid
    float gx = smoothstep(0.055, 0.11, abs(fract(g.x * 2.4 + 0.5) - 0.5));
    float gy = smoothstep(0.055, 0.11, abs(fract(g.y * 2.4 + 0.5) - 0.5));
    float soft = smoothstep(1.38, 0.65, length(g));
    return mix(0.25, 1.0, gx * gy) * soft;
  }

  // ---- Contact-Hardening Soft Ray-Traced Shadows against Metric Depth G-Buffer ----
  float traceShadow(vec3 P0, vec3 n, vec3 toLight, float jit) {
    float maxLen = length(toLight);
    if (maxLen < 1e-4) return 1.0;
    vec3 dir = toLight / maxLen;
    vec3 P = P0 + n * (0.022 * max(-P0.z, 0.20));

    int steps = uRtQuality == 2 ? 48 : (uRtQuality == 1 ? 34 : 20);
    float fSteps = float(steps);
    float occ = 0.0;
    float prevBehind = 0.0;
    float prevD = -1.0;

    for (int i = 0; i < 48; i++) {
      if (i >= steps) break;
      float u = (float(i) + 0.5 + 0.5 * jit) / fSteps;
      float tFrac = pow(u, 1.32);
      float t = tFrac * maxLen;
      vec3 S = P + dir * t;
      float zs = -S.z;
      if (zs < 0.05) { prevD = -1.0; continue; }
      vec2 uv = projectUV(S);
      if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) { prevD = -1.0; continue; }
      float d = texture2D(uDepthTex, uv).r;
      if (d <= 0.0) { prevD = -1.0; continue; }

      float behind = zs - d;
      float lo = 0.028 * d;
      float hi = 0.12 * d + 0.30;
      bool crossed = prevD > 0.0 && prevBehind <= lo && behind > lo && abs(d - prevD) < 0.28 * d;
      float soft = mix(1.0, 1.0 - 0.36 * smoothstep(0.10, 0.85, tFrac), uSoftShadow);

      if (crossed) {
        occ = max(occ, soft);
      } else if (behind > lo && behind < hi) {
        float w = smoothstep(lo, lo * (2.5 + 1.6 * uSoftShadow), behind);
        occ = max(occ, w * soft);
      }
      prevBehind = behind;
      prevD = d;
      if (occ > 0.985) break;
    }
    return 1.0 - clamp(occ, 0.0, 1.0);
  }

  // ---- Cosine-Weighted Fibonacci Hemisphere RTAO & Multi-Bounce RTGI ----
  void traceRTAO_GI(vec3 P0, vec3 n, float jit, float jit2, out float ao, out vec3 gi) {
    ao = 1.0;
    gi = vec3(0.0);
    if (uRtEnabled < 0.5 || (uRtAo < 0.005 && uRtGi < 0.005)) return;

    vec3 T, B;
    makeBasis(n, T, B);
    int numRays = uRtQuality == 2 ? 12 : (uRtQuality == 1 ? 8 : 4);
    int raySteps = uRtQuality == 2 ? 9 : (uRtQuality == 1 ? 7 : 5);
    float fRays = float(numRays), fSteps = float(raySteps);
    float maxDist = clamp(uSceneScale * 0.42, 0.8, 3.8);
    float aoRad = maxDist * 0.58;
    vec3 ro = P0 + n * (0.024 * max(-P0.z, 0.2));

    float occSum = 0.0;
    vec3 bounceSum = vec3(0.0);

    for (int r = 0; r < 12; r++) {
      if (r >= numRays) break;
      float fi = float(r) + jit;
      float cosT = sqrt(clamp(1.0 - (fi / fRays) * 0.92, 0.08, 1.0));
      float sinT = sqrt(max(0.0, 1.0 - cosT * cosT));
      float phi = 2.39996323 * float(r) + jit2 * 6.2831853;
      vec3 rd = normalize(T * (cos(phi) * sinT) + B * (sin(phi) * sinT) + n * cosT);

      bool hit = false;
      float hitDist = maxDist;
      vec2 hitUv = vec2(0.0);
      vec3 hitPos = ro;
      float prevB = 0.0, prevD = -1.0;

      for (int s = 0; s < 9; s++) {
        if (s >= raySteps) break;
        float frac = (float(s) + 0.5 + 0.45 * jit) / fSteps;
        float t = maxDist * frac * frac;
        vec3 S = ro + rd * t;
        if (-S.z < 0.05) break;
        vec2 uv = projectUV(S);
        if (uv.x <= 0.004 || uv.x >= 0.996 || uv.y <= 0.004 || uv.y >= 0.996) break;
        float d = texture2D(uDepthTex, uv).r;
        if (d <= 0.0) { prevD = -1.0; continue; }
        float behind = -S.z - d;
        float lo = 0.024 * d, hi = 0.14 * d + 0.24;
        bool crossed = prevD > 0.0 && prevB <= lo && behind > lo && abs(d - prevD) < 0.30 * d;
        if (crossed || (behind > lo && behind < hi)) {
          hit = true; hitDist = t; hitUv = uv; hitPos = S; break;
        }
        prevB = behind; prevD = d;
      }

      if (hit) {
        occSum += 1.0 - smoothstep(0.02 * aoRad, aoRad, hitDist);
        if (uRtGi > 0.005) {
          vec3 hitAlb = uViewMode == 1 ? vec3(0.55) : srgbToLinear(texture2D(uColorTex, hitUv).rgb);
          vec3 hitN = sampleNorm(hitUv, -rd);
          float facing = smoothstep(-0.12, 0.35, dot(hitN, -rd));
          float lum = rtLuma(hitAlb);
          // Bright emissives (hearth fire, fairy lights, visor, banker lamp) naturally emit bounce GI!
          vec3 emitBounce = hitAlb * (0.22 + 2.2 * smoothstep(0.55, 0.94, lum));
          vec3 dyn = vec3(uAmbient * 0.35);
          for (int li = 0; li < 6; li++) {
            if (li >= uLightCount) break;
            vec3 ld = uLightPos[li] - hitPos;
            float dist = length(ld);
            vec3 ldir = ld / max(dist, 1e-4);
            float lr = dist / max(uLightRange[li], 0.2);
            float gobo = evalGobo(uLightGobo[li], -ldir, uLightAim[li], uLightGoboScale[li]);
            dyn += uLightCol[li] * max(dot(hitN, ldir), 0.0) * gobo / (1.0 + lr * lr);
          }
          float falloff = 1.0 / (1.0 + (hitDist / max(maxDist * 0.55, 0.3)) * (hitDist / max(maxDist * 0.55, 0.3)));
          bounceSum += (hitAlb * dyn + emitBounce * 0.65) * facing * falloff;
        }
      }
    }

    float rawAo = 1.0 - (occSum / fRays);
    ao = mix(1.0, clamp(pow(rawAo, 1.3), 0.16, 1.0), uRtAo);
    gi = (bounceSum / fRays) * 1.25 * uRtGi;
  }

  // ---- Single Depth-Heightfield Reflection Ray with 5-Step Binary Refinement ----
  bool traceReflRay(vec3 ro, vec3 R, float maxDist, float jit, out vec3 outCol, out float outMask) {
    outCol = vec3(0.0);
    outMask = 0.0;
    int steps = uRtQuality == 2 ? 44 : (uRtQuality == 1 ? 28 : 16);
    float fSteps = float(steps);
    float tPrev = 0.0, prevB = 0.0, prevD = -1.0;

    for (int i = 0; i < 44; i++) {
      if (i >= steps) break;
      float frac = (float(i) + 0.55 + 0.45 * jit) / fSteps;
      float t = maxDist * pow(frac, 1.35);
      vec3 S = ro + R * t;
      if (-S.z < 0.05) break;
      vec2 uv = projectUV(S);
      if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) break;
      float d = texture2D(uDepthTex, uv).r;
      if (d <= 0.0) { prevD = -1.0; tPrev = t; continue; }

      float behind = -S.z - d;
      float lo = 0.022 * d, hi = 0.14 * d + 0.28;
      bool crossed = prevD > 0.0 && prevB <= lo && behind > lo && abs(d - prevD) < 0.30 * d;
      if (crossed || (behind > lo && behind < hi)) {
        float a = tPrev, b = t;
        for (int bi = 0; bi < 5; bi++) {
          float mid = 0.5 * (a + b);
          vec3 Sm = ro + R * mid;
          vec2 uvm = projectUV(Sm);
          float dm = texture2D(uDepthTex, uvm).r;
          if (dm > 0.0 && (-Sm.z - dm) > 0.016 * dm) b = mid;
          else a = mid;
        }
        float tHit = 0.5 * (a + b);
        vec3 hitPos = ro + R * tHit;
        vec2 uvHit = projectUV(hitPos);
        vec3 hitAlb = uViewMode == 1 ? vec3(0.55) : srgbToLinear(texture2D(uColorTex, uvHit).rgb);
        vec3 hitN = sampleNorm(uvHit, -R);
        float lum = rtLuma(hitAlb);

        // Relight the reflected hit point by our cinema studio lights so glossy floors reflect real lit colors!
        vec3 reflLit = vec3(uAmbient * 0.55) + hitAlb * (1.85 * smoothstep(0.65, 0.96, lum));
        for (int l = 0; l < 6; l++) {
          if (l >= uLightCount) break;
          vec3 ld = uLightPos[l] - hitPos;
          float dist = length(ld);
          vec3 ldir = ld / max(dist, 1e-4);
          float lr = dist / max(uLightRange[l], 0.2);
          float gobo = evalGobo(uLightGobo[l], -ldir, uLightAim[l], uLightGoboScale[l]);
          reflLit += uLightCol[l] * max(dot(hitN, ldir), 0.0) * gobo / (1.0 + lr * lr);
        }
        vec3 col = hitAlb * mix(reflLit, vec3(1.0), uPlateBlend * 0.45) + hitAlb * (1.35 * smoothstep(0.72, 0.97, lum));

        vec2 edge = smoothstep(vec2(0.0), vec2(0.06), uvHit) * smoothstep(vec2(0.0), vec2(0.06), 1.0 - uvHit);
        float fade = 1.0 - smoothstep(maxDist * 0.60, maxDist, tHit);
        outCol = col;
        outMask = edge.x * edge.y * fade;
        return true;
      }
      tPrev = t; prevB = behind; prevD = d;
    }
    return false;
  }

  // ---- Dual-Sample Glossy Reflections + Smooth Analytic GGX Reflections of Studio Lights ----
  vec3 traceReflections(vec3 P0, vec3 N, vec3 V, float rough, float jit, float jit2, out float hitMask) {
    hitMask = 0.0;
    if (uRtEnabled < 0.5 || uRtRefl < 0.005 || rough > 0.68) return vec3(0.0);

    vec3 Rclean = reflect(-V, N);
    vec3 ro = P0 + N * (0.036 * max(-P0.z, 0.20));
    float maxDist = uSceneScale * 1.85;

    vec3 sceneCol = vec3(0.0);
    float sceneMask = 0.0;
    int numRefl = uRtQuality == 2 ? 2 : 1;
    vec3 T, B;
    makeBasis(Rclean, T, B);

    for (int k = 0; k < 2; k++) {
      if (k >= numRefl) break;
      vec3 R = Rclean;
      if (rough > 0.05) {
        float spread = rough * rough * 0.24;
        float ang = (k == 0 ? jit2 : fract(jit2 + 0.5)) * 6.2831853;
        float rad = sqrt(k == 0 ? jit : fract(jit + 0.37)) * spread;
        R = normalize(Rclean + (T * cos(ang) + B * sin(ang)) * rad);
        if (dot(R, N) < 0.03) R = normalize(R + N * 0.14);
      }
      vec3 c; float m;
      if (traceReflRay(ro, R, maxDist, k == 0 ? jit : fract(jit + 0.5), c, m)) {
        sceneCol += c * m;
        sceneMask += m;
      }
    }
    if (sceneMask > 0.001) {
      sceneCol /= sceneMask;
      sceneMask /= float(numRefl);
    }

    // Smooth analytic GGX studio-light reflections across mirror pools, oiled floors, and polished wood
    vec3 lightSpec = vec3(0.0);
    float lightMask = 0.0;
    for (int i = 0; i < 6; i++) {
      if (i >= uLightCount) break;
      vec3 toL = uLightPos[i] - ro;
      float proj = dot(toL, Rclean);
      if (proj <= 0.05) continue;
      float perp = length(toL - Rclean * proj);
      float rad = max(0.14, uSceneScale * 0.04);
      float cone = rad + proj * (0.035 + rough * rough * 0.45);
      float m = (1.0 - smoothstep(rad * 0.45, cone, perp)) * clamp(rad / max(cone, 1e-4), 0.18, 1.0);
      if (m > 0.005) {
        float gobo = evalGobo(uLightGobo[i], normalize(-toL), uLightAim[i], uLightGoboScale[i]);
        lightSpec += uLightCol[i] * m * (0.4 + 0.6 * gobo) * 1.15;
        lightMask = max(lightMask, clamp(m * 1.3, 0.0, 1.0));
      }
    }

    hitMask = clamp(max(sceneMask, lightMask), 0.0, 1.0);
    return sceneCol * sceneMask + lightSpec;
  }

  // ---- Volumetric Cinema Haze & Projected Gobo Light Shafts ----
  vec3 traceVolumetricShafts(vec3 camPos, vec3 P0, float jit) {
    if (uRtEnabled < 0.5 || uVolumetric < 0.005) return vec3(0.0);
    vec3 seg = P0 - camPos;
    float segLen = min(length(seg), uSceneScale * 1.7);
    if (segLen < 0.05) return vec3(0.0);
    vec3 rd = seg / length(seg);

    // Keep volumetric haze focused inside the physical room volume so distant outdoor skies stay crisp
    float maxHaze = min(segLen, uSceneScale * 1.15);
    int steps = uRtQuality == 2 ? 12 : (uRtQuality == 1 ? 8 : 5);
    float fSteps = float(steps);
    vec3 acc = vec3(0.0);

    for (int s = 0; s < 12; s++) {
      if (s >= steps) break;
      float t = ((float(s) + jit) / fSteps) * maxHaze;
      vec3 S = camPos + rd * t;
      for (int i = 0; i < 6; i++) {
        if (i >= uLightCount) break;
        vec3 d = S - uLightPos[i];
        float dist = length(d);
        vec3 dir = d / max(dist, 1e-4);
        float r = dist / max(uLightRange[i] * 0.55, 0.25);
        float gobo = evalGobo(uLightGobo[i], dir, uLightAim[i], uLightGoboScale[i]);
        float phase = 0.50 + 0.50 * pow(max(dot(rd, -dir), 0.0), 3.2);
        acc += uLightCol[i] * gobo * phase / (1.0 + r * r * 4.4);
      }
    }
    // Gently attenuate indoor haze on far outdoor vistas seen through windows
    float indoorMask = 1.0 - smoothstep(uSceneScale * 1.55, uSceneScale * 2.35, -P0.z);
    return (acc / fSteps) * 0.095 * uVolumetric * mix(0.22, 1.0, indoorMask);
  }

  // Turbo-inspired crisp depth colormap for Buffer Inspector
  vec3 depthPalette(float t) {
    t = clamp(t, 0.0, 1.0);
    vec3 a = vec3(0.08, 0.06, 0.18);
    vec3 b = vec3(0.06, 0.56, 0.68);
    vec3 c = vec3(0.96, 0.68, 0.18);
    vec3 d = vec3(0.98, 0.96, 0.90);
    if (t < 0.35) return mix(a, b, t / 0.35);
    if (t < 0.72) return mix(b, c, (t - 0.35) / 0.37);
    return mix(c, d, (t - 0.72) / 0.28);
  }

  void main() {
    // Background-snap on stretched depth-cliff skirts during sideways parallax:
    // keeps silhouettes 100% watertight with zero foreground texture smearing!
    vec2 sUv = vUv;
    float rawDepth = texture2D(uDepthTex, sUv).r;
    float geomZ = max(-vWorldPos.z, 0.05);
    if (abs(geomZ - rawDepth) > 0.045 * rawDepth) {
      vec2 tx = 4.0 / max(uMapSize, vec2(64.0));
      float bestD = rawDepth;
      vec2 bestUv = sUv;
      vec2 u1 = clamp(vUv + vec2(tx.x, 0.0), vec2(0.001), vec2(0.999));
      vec2 u2 = clamp(vUv - vec2(tx.x, 0.0), vec2(0.001), vec2(0.999));
      vec2 u3 = clamp(vUv + vec2(0.0, tx.y), vec2(0.001), vec2(0.999));
      vec2 u4 = clamp(vUv - vec2(0.0, tx.y), vec2(0.001), vec2(0.999));
      float d1 = texture2D(uDepthTex, u1).r; if (d1 > bestD) { bestD = d1; bestUv = u1; }
      float d2 = texture2D(uDepthTex, u2).r; if (d2 > bestD) { bestD = d2; bestUv = u2; }
      float d3 = texture2D(uDepthTex, u3).r; if (d3 > bestD) { bestD = d3; bestUv = u3; }
      float d4 = texture2D(uDepthTex, u4).r; if (d4 > bestD) { bestD = d4; bestUv = u4; }
      sUv = bestUv;
      rawDepth = bestD;
    }

    vec3 baseSrgb = texture2D(uColorTex, sUv).rgb;
    vec3 N = normalize(sampleNorm(sUv, vNorm));
    float roughTex = texture2D(uRoughTex, sUv).r;
    float rough = clamp(roughTex + uRoughBias, 0.025, 0.98);

    // Buffer Inspector modes (Depth / Normals / Roughness)
    if (uViewMode == 2) {
      float dn = clamp((rawDepth - uZMin) / max(uZMax - uZMin, 0.1), 0.0, 1.0);
      gl_FragColor = vec4(srgbToLinear(depthPalette(1.0 - dn)), vViewDepth);
      return;
    }
    if (uViewMode == 3) {
      gl_FragColor = vec4(srgbToLinear(N * 0.5 + 0.5), vViewDepth);
      return;
    }
    if (uViewMode == 4) {
      gl_FragColor = vec4(srgbToLinear(vec3(rough)), vViewDepth);
      return;
    }

    vec3 albedo = uViewMode == 1 ? vec3(0.56) : srgbToLinear(baseSrgb);
    float screenX = gl_FragCoord.x / max(uResolution.x, 1.0);

    // Live A/B Split Wipe: Left of divider shows raw unlit original camera plate!
    if (uSplitOn > 0.5 && screenX < uSplitX) {
      gl_FragColor = vec4(albedo, vViewDepth);
      return;
    }

    vec3 V = normalize(cameraPosition - vWorldPos);
    float NdotV = max(dot(N, V), 0.001);
    float jit = ign(gl_FragCoord.xy);
    float jit2 = ign(gl_FragCoord.xy + vec2(23.1, 41.7));

    // Heuristic metallic boost for very low roughness specular gold/chrome surfaces
    float metalHint = smoothstep(0.14, 0.05, roughTex) * smoothstep(0.08, 0.45, rtLuma(albedo)) * (uViewMode == 1 ? 0.0 : 0.72);
    // Preserve authentic self-emission from glowing embers, fairy lights, neon visors & banker lamps
    float origLuma = rtLuma(albedo);
    vec3 selfEmit = uViewMode == 1 ? vec3(0.0) : albedo * (smoothstep(0.72, 0.98, origLuma) * 1.45);

    // 1. Ray-Traced Ambient Occlusion & Multi-Bounce Global Illumination
    float rtao;
    vec3 rtgi;
    traceRTAO_GI(vWorldPos, N, jit, jit2, rtao, rtgi);

    // 2. Direct Lighting from all Studio Lights + Projected Cinema Gobos + Soft RT Shadows
    vec3 skyAmb = mix(vec3(0.76, 0.74, 0.72), vec3(0.86, 0.92, 1.04), N.y * 0.5 + 0.5);
    vec3 diffSum = albedo * (skyAmb * uAmbient * rtao + rtgi);
    vec3 specSum = vec3(0.0);

    for (int i = 0; i < 6; i++) {
      if (i >= uLightCount) break;
      vec3 toL = uLightPos[i] - vWorldPos;
      float dist = length(toL);
      vec3 L = toL / max(dist, 1e-4);
      if (dot(N, L) <= 0.0) continue;

      float gobo = evalGobo(uLightGobo[i], -L, uLightAim[i], uLightGoboScale[i]);
      if (gobo <= 0.002) continue;

      float r = dist / max(uLightRange[i], 0.2);
      float att = 1.0 / (1.0 + r * r * 1.05);
      float sh = uRtEnabled > 0.5 ? traceShadow(vWorldPos, N, toL, jit) : 1.0;

      vec3 rad = uLightCol[i] * (att * gobo * sh);
      vec3 dOut, sOut;
      evalPBR(N, V, L, albedo, rad, rough, metalHint, dOut, sOut);
      diffSum += dOut;
      specSum += sOut;
    }

    vec3 relit = diffSum + specSum + selfEmit;
    vec3 col = mix(relit, albedo * mix(1.0, rtao, 0.55) + specSum * 0.6 + selfEmit * 0.5, uPlateBlend);

    // 3. Per-Pixel Roughness Ray-Traced Glossy Specular Reflections
    float reflHit = 0.0;
    vec3 reflCol = traceReflections(vWorldPos, N, V, rough, jit, jit2, reflHit);
    if (reflHit > 0.001) {
      vec3 F = F_Schlick(NdotV, mix(vec3(0.04), albedo, metalHint));
      float glossWeight = (1.0 - smoothstep(0.04, 0.65, rough)) * uRtRefl;
      vec3 rf = clamp(mix(F * 1.9, vec3(0.92), smoothstep(0.10, 0.03, rough)) * glossWeight * reflHit, 0.0, 0.86);
      col = mix(col, reflCol, rf);
    }

    // 4. Volumetric Cinema Haze & Gobo God-Rays
    col += traceVolumetricShafts(cameraPosition, vWorldPos, jit);

    // Write Linear HDR RGB + exact view-space metric depth in .a for downstream optical DoF!
    gl_FragColor = vec4(max(col, 0.0), vViewDepth);
  }
`;
