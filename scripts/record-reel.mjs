import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MEDIA_DIR = path.join(ROOT, 'docs', 'media');
const FRAMES_DIR = '/tmp/lumina-reel-frames-v2';
fs.mkdirSync(MEDIA_DIR, { recursive: true });
fs.rmSync(FRAMES_DIR, { recursive: true, force: true });
fs.mkdirSync(FRAMES_DIR, { recursive: true });

// Remove any stale media files before fresh capture
for (const stale of ['gallery-reflections.png', 'noir-gobo.png', 'hero-chalet-cinema.png', 'gbuffer-grid.png']) {
  fs.rmSync(path.join(MEDIA_DIR, stale), { force: true });
}

const PORT = 5194;
const CDP_PORT = 9334;
const W = 1280;
const H = 720;
const FPS = 24; // True cinema 24fps cadence (576 frames = 24.0s)

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = (t) => {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
};

async function waitForHttp(url, timeoutMs = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try {
      const r = await fetch(url);
      if (r.ok) return;
    } catch {}
    await sleep(150);
  }
  throw new Error(`Timed out waiting for ${url}`);
}

class CDPClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.id = 1;
    this.pending = new Map();
    this.handlers = new Map();
  }
  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((res, rej) => {
      this.ws.addEventListener('open', res, { once: true });
      this.ws.addEventListener('error', rej, { once: true });
    });
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else resolve(msg.result);
      } else if (msg.method && this.handlers.has(msg.method)) {
        for (const fn of this.handlers.get(msg.method)) fn(msg.params);
      }
    });
  }
  on(method, fn) {
    if (!this.handlers.has(method)) this.handlers.set(method, []);
    this.handlers.get(method).push(fn);
  }
  send(method, params = {}) {
    const id = this.id++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (r.exceptionDetails) {
      throw new Error(`Eval error: ${r.exceptionDetails.text} ${r.exceptionDetails.exception?.description || ''}`);
    }
    return r.result?.value;
  }
  async capturePageJpg(outPath) {
    await this.eval(`new Promise(r => requestAnimationFrame(r))`);
    const { data } = await this.send('Page.captureScreenshot', { format: 'jpeg', quality: 94 });
    const buf = Buffer.from(data, 'base64');
    if (buf.length < 18000) throw new Error(`Page frame too small (${buf.length} bytes) at ${outPath}`);
    fs.writeFileSync(outPath, buf);
    return buf.length;
  }
  async capturePagePng(outPath) {
    await this.eval(`new Promise(r => requestAnimationFrame(r))`);
    const { data } = await this.send('Page.captureScreenshot', { format: 'png' });
    const buf = Buffer.from(data, 'base64');
    if (buf.length < 40000) throw new Error(`PNG still too small (${buf.length} bytes) at ${outPath}`);
    fs.writeFileSync(outPath, buf);
    return buf.length;
  }
  async captureCanvasJpg(outPath) {
    const b64 = await this.eval(`(() => {
      const c = document.getElementById('stage-canvas');
      const gl = c.getContext('webgl2');
      if (gl && gl.isContextLost()) throw new Error('WebGL2 context lost!');
      return c.toDataURL('image/jpeg', 0.94).split(',')[1];
    })()`);
    const buf = Buffer.from(b64, 'base64');
    if (buf.length < 14000) throw new Error(`Canvas frame too small (${buf.length} bytes) at ${outPath}`);
    fs.writeFileSync(outPath, buf);
    return buf.length;
  }
  async captureCanvasPng(outPath) {
    const b64 = await this.eval(`document.getElementById('stage-canvas').toDataURL('image/png').split(',')[1]`);
    const buf = Buffer.from(b64, 'base64');
    if (buf.length < 40000) throw new Error(`Canvas PNG too small (${buf.length} bytes) at ${outPath}`);
    fs.writeFileSync(outPath, buf);
    return buf.length;
  }
  close() {
    try { this.ws?.close(); } catch {}
  }
}

const server = spawn('./node_modules/.bin/vite', ['--host', '127.0.0.1', '--port', String(PORT), '--strictPort'], {
  cwd: ROOT,
  stdio: ['ignore', 'pipe', 'pipe'],
});

const chrome = spawn('/usr/bin/google-chrome', [
  '--headless=new',
  `--remote-debugging-port=${CDP_PORT}`,
  `--window-size=${W},${H}`,
  '--force-device-scale-factor=1',
  '--use-gl=angle',
  '--use-angle=gl',
  '--enable-webgl',
  '--ignore-gpu-blocklist',
  '--no-sandbox',
  '--disable-dev-shm-usage',
  '--user-data-dir=/tmp/lumina-chrome-reel-v2',
  'about:blank',
], { stdio: ['ignore', 'pipe', 'pipe'] });

let cdp = null;
let frameIdx = 0;

async function snapPage() {
  const name = `f_${String(frameIdx++).padStart(5, '0')}.jpg`;
  return cdp.capturePageJpg(path.join(FRAMES_DIR, name));
}
async function snapCanvas() {
  const name = `f_${String(frameIdx++).padStart(5, '0')}.jpg`;
  return cdp.captureCanvasJpg(path.join(FRAMES_DIR, name));
}

try {
  await waitForHttp(`http://127.0.0.1:${PORT}/`);
  await waitForHttp(`http://127.0.0.1:${CDP_PORT}/json/list`);
  const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
  const page = targets.find((t) => t.type === 'page') || targets[0];
  cdp = new CDPClient(page.webSocketDebuggerUrl);
  await cdp.connect();
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: W, height: H, deviceScaleFactor: 1, mobile: false,
  });

  cdp.on('Runtime.consoleAPICalled', (p) => {
    if (p.type === 'error') {
      console.error('CONSOLE_ERR:', (p.args || []).map((a) => a.value ?? a.description ?? '').join(' '));
    }
  });
  cdp.on('Runtime.exceptionThrown', (p) => {
    console.error('PAGE_EXC:', p.exceptionDetails?.text, p.exceptionDetails?.exception?.description || '');
  });

  await cdp.send('Page.navigate', { url: `http://127.0.0.1:${PORT}/` });
  await cdp.eval(`new Promise((res, rej) => {
    const t0 = Date.now();
    const tick = () => {
      if (window.__stage && window.__stage.ready) return res(true);
      if (Date.now() - t0 > 20000) return rej(new Error('Stage ready timeout'));
      setTimeout(tick, 100);
    };
    tick();
  })`);
  await sleep(300);

  // Deterministic single-render-per-frame capture (zero GPU TDR)
  await cdp.eval(`window.__stage.pauseLoop(true); window.__stage.setSway(false); window.__stage.setRt({ rtQuality: 2 });`);

  // =========================================================================
  // ACT 1 (0..115, 4.8s): Alpine Christmas Chalet — Studio UI + Live A/B Wipe
  // =========================================================================
  console.log('Recording Act 1: Alpine Christmas Chalet UI & A/B Split...');
  const alpineB = await cdp.eval(`window.__stage.getBounds()`);
  const aPiv = alpineB.heroPivot;
  const aS = alpineB.sceneScale;

  await cdp.eval(`(() => {
    window.__stage.setClean(false);
    window.__stage.setInspector(true, 'lighting');
    window.__stage.showGizmos(true);
    window.__stage.setSplit(false);
    window.__stage.setScope(false);
  })()`);

  for (let i = 0; i < 44; i++) {
    const u = i / 43;
    const t = i / FPS;
    const flicker = 3.25 + 0.25 * Math.sin(t * 9.0) + 0.12 * Math.sin(t * 17.0);
    const camX = lerp(-0.22, 0.18, smooth(u));
    const camY = lerp(0.04, -0.02, smooth(u));
    const camZ = lerp(-0.04, -0.26, smooth(u));
    await cdp.eval(`(() => {
      window.__stage.setLight(0, { intensity: ${flicker} });
      window.__stage.setCam([${camX}, ${camY}, ${camZ}], [0, -0.02, ${-aPiv}], 39.2);
      window.__stage.renderNow(${t});
    })()`);
    if (i === 20) await cdp.capturePagePng(path.join(MEDIA_DIR, 'hero-chalet-ui.png'));
    await snapPage();
  }

  // 1b. CinemaScope 2.39:1 + Live A/B Split Wipe across Original Plate vs Lumina RT (72 frames)
  await cdp.eval(`(() => {
    window.__stage.showGizmos(false);
    window.__stage.setInspector(false);
    window.__stage.setScope(true);
    window.__stage.setSplit(true, 0.06);
  })()`);

  for (let i = 0; i < 72; i++) {
    const u = i / 71;
    const t = (44 + i) / FPS;
    let sx;
    if (u < 0.45) sx = lerp(0.06, 0.92, smooth(u / 0.45));
    else if (u < 0.80) sx = lerp(0.92, 0.46, smooth((u - 0.45) / 0.35));
    else sx = lerp(0.46, 0.50, smooth((u - 0.80) / 0.20));
    const camX = lerp(0.18, -0.14, smooth(u));
    const camZ = lerp(-0.26, -0.34, smooth(u));
    const flicker = 3.35 + 0.22 * Math.sin(t * 8.5);
    await cdp.eval(`(() => {
      window.__stage.setSplit(true, ${sx});
      window.__stage.setLight(0, { intensity: ${flicker} });
      window.__stage.setCam([${camX}, 0.01, ${camZ}], [0, -0.02, ${-aPiv}], 39.0);
      window.__stage.renderNow(${t});
    })()`);
    if (i === 60) await cdp.capturePagePng(path.join(MEDIA_DIR, 'ab-split-chalet.png'));
    await snapPage();
  }

  // =========================================================================
  // ACT 2 (116..223, 4.5s): 2-Layer LDI 3D Mesh + G-Buffer Breakdown & 3D Swoop
  // =========================================================================
  console.log('Recording Act 2: 3D LiDAR Mesh + G-Buffer Breakdown & 3D Swoop...');
  await cdp.eval(`(() => {
    window.__stage.setSplit(false);
    window.__stage.setScope(false);
    window.__stage.setClean(true);
  })()`);

  for (let i = 0; i < 108; i++) {
    const u = i / 107;
    const t = (116 + i) / FPS;
    let vm = 0;
    if (i < 28) vm = 5;       // 3D LiDAR Mesh Wireframe
    else if (i < 48) vm = 2;  // 24-bit Metric Depth
    else if (i < 68) vm = 3;  // Camera-Space Surface Normals
    else if (i < 86) vm = 1;  // Sculptural Clay RT Relight
    else vm = 0;              // Full Beauty RT

    const camX = lerp(-0.46, 0.36, smooth(u));
    const camY = lerp(0.15, 0.04, smooth(u));
    const camZ = lerp(-0.32, -0.44, smooth(u));
    const lx = lerp(-0.48, 0.30, smooth(u)) * aS;
    const ly = (0.04 + 0.14 * Math.sin(u * Math.PI * 1.3)) * aS;
    const lz = -aPiv + 0.30 * aS;
    const keyInt = vm === 1 ? 2.15 : 3.45;
    const exp = vm === 1 ? 0.92 : 1.16;

    await cdp.eval(`(() => {
      window.__stage.setViewMode(${vm});
      window.__stage.setOptics({ exposure: ${exp} });
      window.__stage.setLight(0, { pos: [${lx}, ${ly}, ${lz}], aimAt: [0, -0.15, ${-aPiv}], intensity: ${keyInt} });
      window.__stage.setCam([${camX}, ${camY}, ${camZ}], [0, -0.04, ${-aPiv}], 38.5);
      window.__stage.renderNow(${t});
    })()`);
    if (i === 12) await cdp.captureCanvasPng(path.join(MEDIA_DIR, 'gbuffer-mesh.png'));
    if (i === 36) await cdp.captureCanvasPng(path.join(MEDIA_DIR, 'gbuffer-depth.png'));
    if (i === 56) await cdp.captureCanvasPng(path.join(MEDIA_DIR, 'gbuffer-normals.png'));
    if (i === 76) await cdp.captureCanvasPng(path.join(MEDIA_DIR, 'gbuffer-clay.png'));
    await snapCanvas();
  }

  // =========================================================================
  // ACT 3 (224..307, 3.5s): Venetian Mirror Colonnade — 3D Dolly + Reflections + Rack Focus
  // =========================================================================
  console.log('Recording Act 3: Venetian Mirror Colonnade Reflections & Rack Focus...');
  const venB = await cdp.eval(`(async () => {
    window.__stage.setViewMode(0);
    window.__stage.setClean(true);
    window.__stage.setScope(true);
    await window.__stage.loadSet('venetian-palazzo');
    return window.__stage.getBounds();
  })()`);
  const vPiv = venB.heroPivot;
  const vS = venB.sceneScale;

  for (let i = 0; i < 84; i++) {
    const u = i / 83;
    const t = (224 + i) / FPS;
    const camX = lerp(-0.20, 0.20, smooth(u));
    const camY = 0.06 * Math.sin(u * Math.PI);
    const camZ = lerp(-0.08, -0.44, smooth(u));

    const ang = lerp(-0.85, 0.85, smooth(u));
    const l0x = Math.sin(ang) * 0.48 * vS;
    const l0y = (0.34 + 0.08 * Math.cos(ang)) * vS;
    const l0z = -vPiv + Math.cos(ang) * 0.30 * vS;

    const l1x = -Math.sin(ang) * 0.46 * vS;
    const l1y = 0.24 * vS;
    const l1z = -vPiv - Math.cos(ang) * 0.20 * vS;

    const focusD = u < 0.5
      ? lerp(vPiv * 0.74, vPiv * 1.24, smooth(u * 2))
      : lerp(vPiv * 1.24, vPiv * 0.96, smooth((u - 0.5) * 2));

    await cdp.eval(`(() => {
      window.__stage.setOptics({ aperture: 0.36, focusDist: ${focusD}, anamorphic: 0.38, bloom: 0.36, exposure: 1.02 });
      window.__stage.setLight(0, { pos: [${l0x}, ${l0y}, ${l0z}], aimAt: [0, -0.22, ${-vPiv}], intensity: 2.65 });
      window.__stage.setLight(1, { pos: [${l1x}, ${l1y}, ${l1z}], aimAt: [0, -0.18, ${-vPiv}], intensity: 2.25 });
      window.__stage.setCam([${camX}, ${camY}, ${camZ}], [0, -0.02, ${-vPiv}], 39.2);
      window.__stage.renderNow(${t});
    })()`);
    if (i === 46) await cdp.captureCanvasPng(path.join(MEDIA_DIR, 'venetian-palazzo.png'));
    await snapCanvas();
  }

  // =========================================================================
  // ACT 4 (308..391, 3.5s): 1948 Noir Detective Study — Venetian Blinds Gobo + 3D Parallax
  // =========================================================================
  console.log('Recording Act 4: 1948 Noir Detective Study Venetian Blinds Gobo...');
  const noirB = await cdp.eval(`(async () => {
    window.__stage.setClean(true);
    window.__stage.setScope(true);
    await window.__stage.loadSet('noir-detective');
    return window.__stage.getBounds();
  })()`);
  const nPiv = noirB.heroPivot;
  const nS = noirB.sceneScale;

  for (let i = 0; i < 84; i++) {
    const u = i / 83;
    const t = (308 + i) / FPS;
    const camX = lerp(0.26, -0.20, smooth(u));
    const camY = lerp(0.05, 0.0, smooth(u));
    const camZ = lerp(-0.06, -0.36, smooth(u));

    const lx = lerp(0.46, -0.14, smooth(u)) * nS;
    const ly = lerp(0.34, 0.22, smooth(u)) * nS;
    const lz = -nPiv + 0.30 * nS;
    const aimX = lerp(-0.18, 0.14, smooth(u)) * nS;
    const aimY = lerp(-0.12, -0.04, smooth(u)) * nS;

    await cdp.eval(`(() => {
      window.__stage.setOptics({ aperture: 0.26, focusDist: ${nPiv * 0.92} });
      window.__stage.setLight(0, { pos: [${lx}, ${ly}, ${lz}], aimAt: [${aimX}, ${aimY}, ${-nPiv - 0.5}], gobo: 1, goboScale: 1.35, intensity: 4.1 });
      window.__stage.setCam([${camX}, ${camY}, ${camZ}], [0, -0.03, ${-nPiv}], 38.0);
      window.__stage.renderNow(${t});
    })()`);
    if (i === 38) await cdp.captureCanvasPng(path.join(MEDIA_DIR, 'noir-detective.png'));
    await snapCanvas();
  }

  // =========================================================================
  // ACT 5 (392..475, 3.5s): Factory Cyber Atelier — Orbiting Neon Lights & Anamorphic Flare
  // =========================================================================
  console.log('Recording Act 5: Factory Cyber Atelier Neon Droid Stage...');
  const cybB = await cdp.eval(`(async () => {
    window.__stage.setClean(true);
    window.__stage.setScope(true);
    await window.__stage.loadSet('cyber-foundry');
    return window.__stage.getBounds();
  })()`);
  const cPiv = cybB.heroPivot;
  const cS = cybB.sceneScale;

  for (let i = 0; i < 84; i++) {
    const u = i / 83;
    const t = (392 + i) / FPS;
    const camX = lerp(-0.28, 0.26, smooth(u));
    const camY = lerp(0.02, 0.10, smooth(u));
    const camZ = lerp(-0.08, -0.34, smooth(u));
    const fov = lerp(40.0, 36.8, smooth(u));

    const theta = u * Math.PI * 1.45;
    const mX = Math.cos(theta + Math.PI) * 0.48 * cS;
    const mY = (0.18 + 0.12 * Math.sin(theta * 2)) * cS;
    const mZ = -cPiv + Math.sin(theta + Math.PI) * 0.28 * cS;

    const cX = Math.cos(theta) * 0.48 * cS;
    const cY = (0.24 - 0.10 * Math.sin(theta * 2)) * cS;
    const cZ = -cPiv + Math.sin(theta) * 0.28 * cS;

    await cdp.eval(`(() => {
      window.__stage.setOptics({ aperture: 0.30, focusDist: ${cPiv * 0.90}, anamorphic: 0.72, bloom: 0.56 });
      window.__stage.setLight(0, { pos: [${mX}, ${mY}, ${mZ}], aimAt: [0, 0.12, ${-cPiv}], intensity: 3.55 });
      window.__stage.setLight(1, { pos: [${cX}, ${cY}, ${cZ}], aimAt: [0, 0.12, ${-cPiv}], intensity: 3.55 });
      window.__stage.setCam([${camX}, ${camY}, ${camZ}], [0, 0.24, ${-cPiv}], ${fov});
      window.__stage.renderNow(${t});
    })()`);
    if (i === 42) await cdp.captureCanvasPng(path.join(MEDIA_DIR, 'cyber-atelier.png'));
    await snapCanvas();
  }

  // =========================================================================
  // ACT 6 (476..575, 4.16s): Kyoto Cedar Pavilion Crane + Alpine Xmas Hero Finale
  // =========================================================================
  console.log('Recording Act 6a: Kyoto Cedar Pavilion Golden Hour 3D Crane...');
  const kyoB = await cdp.eval(`(async () => {
    window.__stage.setClean(true);
    window.__stage.setScope(true);
    await window.__stage.loadSet('kyoto-pavilion');
    return window.__stage.getBounds();
  })()`);
  const kPiv = kyoB.heroPivot;
  const kS = kyoB.sceneScale;

  for (let i = 0; i < 60; i++) {
    const u = i / 59;
    const t = (476 + i) / FPS;
    const camX = lerp(-0.26, 0.30, smooth(u));
    const camY = lerp(0.02, 0.10, smooth(u));
    const camZ = lerp(-0.08, -0.38, smooth(u));
    const sunX = lerp(-0.55, 0.20, smooth(u)) * kS;

    await cdp.eval(`(() => {
      window.__stage.setOptics({ aperture: 0.26, focusDist: ${kPiv * 0.94}, bloom: 0.50 });
      window.__stage.setLight(0, { pos: [${sunX}, ${0.26 * kS}, ${-kPiv + 0.32 * kS}], aimAt: [0, -0.08, ${-kPiv}], intensity: 3.55 });
      window.__stage.setCam([${camX}, ${camY}, ${camZ}], [0, -0.04, ${-kPiv}], 39.0);
      window.__stage.renderNow(${t});
    })()`);
    if (i === 36) await cdp.captureCanvasPng(path.join(MEDIA_DIR, 'kyoto-pavilion.png'));
    await snapCanvas();
  }

  console.log('Recording Act 6b: Alpine Christmas Chalet Hero Finale...');
  await cdp.eval(`(async () => {
    window.__stage.setClean(true);
    window.__stage.setScope(true);
    await window.__stage.loadSet('alpine-chalet');
  })()`);

  for (let i = 0; i < 40; i++) {
    const u = i / 39;
    const t = (536 + i) / FPS;
    const camZ = lerp(-0.42, -0.06, smooth(u));
    const camX = lerp(0.24, -0.04, smooth(u));
    const flicker = 3.45 + 0.26 * Math.sin(t * 8.0) + 0.12 * Math.sin(t * 15.0);
    await cdp.eval(`(() => {
      window.__stage.setOptics({ aperture: 0.22, focusDist: ${aPiv * 0.94}, bloom: 0.54 });
      window.__stage.setLight(0, { intensity: ${flicker} });
      window.__stage.setCam([${camX}, 0.02, ${camZ}], [0, -0.02, ${-aPiv}], 39.2);
      window.__stage.renderNow(${t});
    })()`);
    if (i === 30) await cdp.captureCanvasPng(path.join(MEDIA_DIR, 'hero-chalet-cinema.png'));
    await snapCanvas();
  }

  console.log(`Captured ${frameIdx} valid frames at ${W}x${H} @ ${FPS}fps! Encoding MP4, preview GIF, and 2x2 G-buffer grid...`);
} finally {
  cdp?.close();
  chrome.kill('SIGTERM');
  server.kill('SIGTERM');
}

// Encode crisp 720p24 H.264 MP4 (GitHub / web compatible yuv420p + faststart, <10 MB)
const mp4Path = path.join(MEDIA_DIR, 'demo.mp4');
execFileSync('ffmpeg', [
  '-y',
  '-framerate', String(FPS),
  '-i', path.join(FRAMES_DIR, 'f_%05d.jpg'),
  '-c:v', 'libx264',
  '-pix_fmt', 'yuv420p',
  '-preset', 'slow',
  '-crf', '25',
  '-maxrate', '2800k',
  '-bufsize', '5600k',
  '-movflags', '+faststart',
  mp4Path,
], { stdio: 'pipe' });

// Generate crisp GitHub-friendly README preview GIF (480w @ 8fps, 2-pass palette, <8 MB)
const gifPath = path.join(MEDIA_DIR, 'demo-preview.gif');
const palPath = '/tmp/lumina-palette-v2.png';
execFileSync('ffmpeg', [
  '-y',
  '-i', mp4Path,
  '-vf', 'fps=7,scale=460:-1:flags=lanczos,palettegen=max_colors=80:stats_mode=diff',
  '-update', '1',
  '-frames:v', '1',
  palPath,
], { stdio: 'pipe' });
execFileSync('ffmpeg', [
  '-y',
  '-i', mp4Path,
  '-i', palPath,
  '-lavfi', 'fps=7,scale=460:-1:flags=lanczos[x];[x][1:v]paletteuse=dither=bayer:bayer_scale=3:diff_mode=rectangle',
  gifPath,
], { stdio: 'pipe' });

// Stitch 2x2 3D & G-Buffer Pipeline Breakdown image (3D LiDAR Mesh | Metric Depth / Normals | Clay RT)
const gridPath = path.join(MEDIA_DIR, 'gbuffer-grid.png');
execFileSync('ffmpeg', [
  '-y',
  '-i', path.join(MEDIA_DIR, 'gbuffer-mesh.png'),
  '-i', path.join(MEDIA_DIR, 'gbuffer-depth.png'),
  '-i', path.join(MEDIA_DIR, 'gbuffer-normals.png'),
  '-i', path.join(MEDIA_DIR, 'gbuffer-clay.png'),
  '-filter_complex', '[0:v]scale=640:360[a];[1:v]scale=640:360[b];[2:v]scale=640:360[c];[3:v]scale=640:360[d];[a][b]hstack[top];[c][d]hstack[bot];[top][bot]vstack',
  '-update', '1',
  '-frames:v', '1',
  gridPath,
], { stdio: 'pipe' });

for (const tmpName of ['gbuffer-mesh.png', 'gbuffer-depth.png', 'gbuffer-normals.png', 'gbuffer-clay.png']) {
  fs.rmSync(path.join(MEDIA_DIR, tmpName), { force: true });
}
fs.rmSync(FRAMES_DIR, { recursive: true, force: true });
fs.rmSync('/tmp/lumina-chrome-reel-v2', { recursive: true, force: true });
fs.rmSync(palPath, { force: true });

const stats = fs.readdirSync(MEDIA_DIR).sort().map((f) => {
  const s = fs.statSync(path.join(MEDIA_DIR, f));
  return `${f}: ${(s.size / (1024 * 1024)).toFixed(2)} MB`;
});
console.log('MEDIA_FILES:\n' + stats.join('\n'));
