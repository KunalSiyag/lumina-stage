import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = '/home/kunalsiyag/code/experiments/lumina-stage';
const MEDIA_DIR = path.join(ROOT, 'docs', 'media');
const FRAMES_DIR = '/tmp/lumina-reel-frames';
fs.mkdirSync(MEDIA_DIR, { recursive: true });
fs.rmSync(FRAMES_DIR, { recursive: true, force: true });
fs.mkdirSync(FRAMES_DIR, { recursive: true });

const PORT = 5194;
const CDP_PORT = 9334;
const W = 1280;
const H = 720;
const FPS = 30;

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
    await this.eval(`new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))`);
    const { data } = await this.send('Page.captureScreenshot', { format: 'jpeg', quality: 95 });
    const buf = Buffer.from(data, 'base64');
    if (buf.length < 18000) throw new Error(`Page frame too small (${buf.length} bytes) at ${outPath}`);
    fs.writeFileSync(outPath, buf);
    return buf.length;
  }
  async capturePagePng(outPath) {
    await this.eval(`new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))`);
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
      return c.toDataURL('image/jpeg', 0.95).split(',')[1];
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
  '--user-data-dir=/tmp/lumina-chrome-reel2',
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
  await sleep(350);

  // Pause background 60fps loop so every frame renders strictly once (zero GPU TDR)
  await cdp.eval(`window.__stage.pauseLoop(true); window.__stage.setRt({ rtQuality: 2 });`);

  // =========================================================================
  // ACT 1 (0..134, 4.5s): Nordic Winter Chalet — Studio UI + Live A/B Wipe
  // =========================================================================
  console.log('Recording Act 1: Nordic Winter Chalet UI & A/B Split...');
  const chaletB = await cdp.eval(`window.__stage.getBounds()`);
  const cZ = chaletB.zMed;
  const cS = chaletB.sceneScale;

  await cdp.eval(`(() => {
    window.__stage.setClean(false);
    window.__stage.setInspector(true, 'lighting');
    window.__stage.showGizmos(true);
    window.__stage.setSplit(false);
    window.__stage.setScope(false);
  })()`);

  for (let i = 0; i < 45; i++) {
    const u = i / 44;
    const t = i / FPS;
    const flicker = 3.25 + 0.25 * Math.sin(t * 9.0) + 0.12 * Math.sin(t * 17.0);
    const camX = lerp(-0.10, 0.06, smooth(u));
    const camY = lerp(0.02, -0.015, smooth(u));
    await cdp.eval(`(() => {
      window.__stage.setLight(0, { intensity: ${flicker} });
      window.__stage.setCam([${camX}, ${camY}, 0.02], [0, 0, ${-cZ}], 39.5);
      window.__stage.renderNow(${t});
    })()`);
    if (i === 18) await cdp.capturePagePng(path.join(MEDIA_DIR, 'hero-chalet-ui.png'));
    await snapPage();
  }

  // 1b. CinemaScope 2.39:1 + Live A/B Split Wipe sweep across Original Plate vs Lumina RT (90 frames)
  await cdp.eval(`(() => {
    window.__stage.showGizmos(false);
    window.__stage.setInspector(false);
    window.__stage.setScope(true);
    window.__stage.setSplit(true, 0.06);
  })()`);

  for (let i = 0; i < 90; i++) {
    const u = i / 89;
    const t = (45 + i) / FPS;
    let sx;
    if (u < 0.45) sx = lerp(0.06, 0.92, smooth(u / 0.45));
    else if (u < 0.80) sx = lerp(0.92, 0.46, smooth((u - 0.45) / 0.35));
    else sx = lerp(0.46, 0.50, smooth((u - 0.80) / 0.20));
    const flicker = 3.35 + 0.20 * Math.sin(t * 8.5);
    await cdp.eval(`(() => {
      window.__stage.setSplit(true, ${sx});
      window.__stage.setLight(0, { intensity: ${flicker} });
      window.__stage.setCam([0.03, 0.0, 0.02], [0, 0, ${-cZ}], 39.5);
      window.__stage.renderNow(${t});
    })()`);
    if (i === 76) await cdp.capturePagePng(path.join(MEDIA_DIR, 'ab-split-chalet.png'));
    await snapPage();
  }

  // =========================================================================
  // ACT 2 (135..239, 3.5s): G-Buffer Breakdown (Depth -> Normals -> Clay -> Beauty + Moving Light)
  // =========================================================================
  console.log('Recording Act 2: G-Buffer Breakdown & Real-Time Relight...');
  await cdp.eval(`(() => {
    window.__stage.setSplit(false);
    window.__stage.setScope(false);
    window.__stage.setClean(true);
  })()`);

  for (let i = 0; i < 105; i++) {
    const u = i / 104;
    const t = (135 + i) / FPS;
    let vm = 0;
    if (i < 22) vm = 2;       // Metric Depth
    else if (i < 44) vm = 3;  // Camera-Space Normals
    else if (i < 68) vm = 1;  // Clay RT
    else vm = 0;              // Beauty RT

    const sweep = Math.sin(u * Math.PI * 1.4);
    const lx = lerp(-0.46, 0.26, smooth(u)) * cS;
    const ly = (0.02 + 0.14 * sweep) * cS;
    const lz = -cZ + 0.26 * cS;
    const camZ = lerp(0.02, -0.32, smooth(u));

    await cdp.eval(`(() => {
      window.__stage.setViewMode(${vm});
      window.__stage.setLight(0, { pos: [${lx}, ${ly}, ${lz}], aimAt: [0, -0.2, ${-cZ}], intensity: 3.55 });
      window.__stage.setCam([0, 0, ${camZ}], [0, 0, ${-cZ}], 38.5);
      window.__stage.renderNow(${t});
    })()`);
    if (i === 10) await cdp.captureCanvasPng(path.join(MEDIA_DIR, 'gbuffer-depth.png'));
    if (i === 32) await cdp.captureCanvasPng(path.join(MEDIA_DIR, 'gbuffer-normals.png'));
    if (i === 56) await cdp.captureCanvasPng(path.join(MEDIA_DIR, 'gbuffer-clay.png'));
    if (i === 92) await cdp.captureCanvasPng(path.join(MEDIA_DIR, 'gbuffer-beauty.png'));
    await snapCanvas();
  }

  // =========================================================================
  // ACT 3 (240..359, 4.0s): Brutalist Gallery — Glossy Mirror Pool RT Reflections + Rack Focus
  // =========================================================================
  console.log('Recording Act 3: Brutalist Gallery Reflections & Rack Focus...');
  const galB = await cdp.eval(`(async () => {
    window.__stage.setViewMode(0);
    window.__stage.setClean(true);
    window.__stage.setScope(true);
    await window.__stage.loadSet('brutalist-gallery');
    return window.__stage.getBounds();
  })()`);
  const gZ = galB.zMed;
  const gS = galB.sceneScale;

  for (let i = 0; i < 120; i++) {
    const u = i / 119;
    const t = (240 + i) / FPS;
    const camX = lerp(-0.22, 0.22, smooth(u));
    const camY = 0.06 * Math.sin(u * Math.PI);
    const camZ = lerp(0.04, -0.30, smooth(u));

    const ang = lerp(-0.9, 0.9, smooth(u));
    const l0x = Math.sin(ang) * 0.52 * gS;
    const l0y = (0.34 + 0.08 * Math.cos(ang)) * gS;
    const l0z = -gZ + Math.cos(ang) * 0.30 * gS;

    const l1x = -Math.sin(ang) * 0.50 * gS;
    const l1y = 0.24 * gS;
    const l1z = -gZ - Math.cos(ang) * 0.22 * gS;

    const focusD = u < 0.5
      ? lerp(gZ * 0.68, gZ * 1.32, smooth(u * 2))
      : lerp(gZ * 1.32, gZ * 0.96, smooth((u - 0.5) * 2));

    await cdp.eval(`(() => {
      window.__stage.setOptics({ aperture: 0.46, focusDist: ${focusD}, anamorphic: 0.42 });
      window.__stage.setLight(0, { pos: [${l0x}, ${l0y}, ${l0z}], aimAt: [0, -0.3, ${-gZ}], intensity: 3.45 });
      window.__stage.setLight(1, { pos: [${l1x}, ${l1y}, ${l1z}], aimAt: [0, -0.2, ${-gZ}], intensity: 2.9 });
      window.__stage.setCam([${camX}, ${camY}, ${camZ}], [0, -0.05, ${-gZ}], 39);
      window.__stage.renderNow(${t});
    })()`);
    if (i === 65) await cdp.captureCanvasPng(path.join(MEDIA_DIR, 'gallery-reflections.png'));
    await snapCanvas();
  }

  // =========================================================================
  // ACT 4 (360..479, 4.0s): 1948 Noir Office — Animated Venetian Blinds Optical Gobo
  // =========================================================================
  console.log('Recording Act 4: 1948 Noir Office Venetian Blinds Gobo...');
  const noirB = await cdp.eval(`(async () => {
    window.__stage.setClean(true);
    window.__stage.setScope(true);
    await window.__stage.loadSet('noir-office');
    return window.__stage.getBounds();
  })()`);
  const nZ = noirB.zMed;
  const nS = noirB.sceneScale;

  for (let i = 0; i < 120; i++) {
    const u = i / 119;
    const t = (360 + i) / FPS;
    const camX = lerp(0.14, -0.14, smooth(u));
    const camY = lerp(0.03, 0.0, smooth(u));
    const camZ = lerp(0.04, -0.30, smooth(u));

    const lx = lerp(0.46, -0.16, smooth(u)) * nS;
    const ly = lerp(0.34, 0.22, smooth(u)) * nS;
    const lz = -nZ + 0.30 * nS;
    const aimX = lerp(-0.18, 0.14, smooth(u)) * nS;
    const aimY = lerp(-0.14, -0.04, smooth(u)) * nS;

    await cdp.eval(`(() => {
      window.__stage.setOptics({ aperture: 0.26, focusDist: ${nZ * 0.90} });
      window.__stage.setLight(0, { pos: [${lx}, ${ly}, ${lz}], aimAt: [${aimX}, ${aimY}, ${-nZ - 0.5}], gobo: 1, goboScale: 1.35, intensity: 4.1 });
      window.__stage.setCam([${camX}, ${camY}, ${camZ}], [0, -0.04, ${-nZ}], 36);
      window.__stage.renderNow(${t});
    })()`);
    if (i === 52) await cdp.captureCanvasPng(path.join(MEDIA_DIR, 'noir-gobo.png'));
    await snapCanvas();
  }

  // =========================================================================
  // ACT 5 (480..599, 4.0s): Factory Cyber Atelier — Orbiting Neon Lights & Anamorphic Flare
  // =========================================================================
  console.log('Recording Act 5: Factory Cyber Atelier Neon Stage...');
  const cybB = await cdp.eval(`(async () => {
    window.__stage.setClean(true);
    window.__stage.setScope(true);
    await window.__stage.loadSet('neon-atelier');
    return window.__stage.getBounds();
  })()`);
  const aZ = cybB.zMed;
  const aS = cybB.sceneScale;

  for (let i = 0; i < 120; i++) {
    const u = i / 119;
    const t = (480 + i) / FPS;
    const camX = lerp(-0.16, 0.16, smooth(u));
    const camY = lerp(-0.02, 0.06, smooth(u));
    const camZ = lerp(0.04, -0.26, smooth(u));
    const fov = lerp(35.5, 31.0, smooth(u));

    const theta = u * Math.PI * 1.45;
    const mX = Math.cos(theta + Math.PI) * 0.48 * aS;
    const mY = (0.18 + 0.12 * Math.sin(theta * 2)) * aS;
    const mZ = -aZ + Math.sin(theta + Math.PI) * 0.28 * aS;

    const cX = Math.cos(theta) * 0.48 * aS;
    const cY = (0.24 - 0.10 * Math.sin(theta * 2)) * aS;
    const cZ = -aZ + Math.sin(theta) * 0.28 * aS;

    await cdp.eval(`(() => {
      window.__stage.setOptics({ aperture: 0.34, focusDist: ${aZ * 0.90}, anamorphic: 0.72, bloom: 0.62 });
      window.__stage.setLight(0, { pos: [${mX}, ${mY}, ${mZ}], aimAt: [0, 0.05, ${-aZ}], intensity: 3.6 });
      window.__stage.setLight(1, { pos: [${cX}, ${cY}, ${cZ}], aimAt: [0, 0.05, ${-aZ}], intensity: 3.6 });
      window.__stage.setCam([${camX}, ${camY}, ${camZ}], [0, 0.02, ${-aZ}], ${fov});
      window.__stage.renderNow(${t});
    })()`);
    if (i === 55) await cdp.captureCanvasPng(path.join(MEDIA_DIR, 'cyber-atelier.png'));
    await snapCanvas();
  }

  // =========================================================================
  // ACT 6 (600..659, 2.0s): Festive Factory Xmas Hero Finale (Nordic Winter Chalet)
  // =========================================================================
  console.log('Recording Act 6: Factory Xmas Chalet Hero Finale...');
  await cdp.eval(`(async () => {
    window.__stage.setClean(true);
    window.__stage.setScope(true);
    await window.__stage.loadSet('winter-chalet');
  })()`);

  for (let i = 0; i < 60; i++) {
    const u = i / 59;
    const t = (600 + i) / FPS;
    const camZ = lerp(-0.30, 0.04, smooth(u));
    const camX = lerp(-0.08, 0.04, smooth(u));
    const flicker = 3.4 + 0.28 * Math.sin(t * 8.0) + 0.14 * Math.sin(t * 15.0);
    await cdp.eval(`(() => {
      window.__stage.setOptics({ aperture: 0.22, focusDist: ${cZ * 0.92}, bloom: 0.56 });
      window.__stage.setLight(0, { intensity: ${flicker} });
      window.__stage.setCam([${camX}, 0.01, ${camZ}], [0, 0, ${-cZ}], 39.5);
      window.__stage.renderNow(${t});
    })()`);
    if (i === 48) await cdp.captureCanvasPng(path.join(MEDIA_DIR, 'hero-chalet-cinema.png'));
    await snapCanvas();
  }

  console.log(`Captured ${frameIdx} valid frames at ${W}x${H}! Encoding MP4, preview GIF, and 2x2 G-buffer grid...`);
} finally {
  cdp?.close();
  chrome.kill('SIGTERM');
  server.kill('SIGTERM');
}

// Encode crisp 720p30 H.264 MP4 (GitHub / web compatible yuv420p + faststart)
const mp4Path = path.join(MEDIA_DIR, 'demo.mp4');
execFileSync('ffmpeg', [
  '-y',
  '-framerate', String(FPS),
  '-i', path.join(FRAMES_DIR, 'f_%05d.jpg'),
  '-c:v', 'libx264',
  '-pix_fmt', 'yuv420p',
  '-preset', 'slow',
  '-crf', '19',
  '-movflags', '+faststart',
  mp4Path,
], { stdio: 'pipe' });

// Generate crisp GitHub-friendly README preview GIF (640w @ 12fps, 2-pass palette)
const gifPath = path.join(MEDIA_DIR, 'demo-preview.gif');
const palPath = '/tmp/lumina-palette.png';
execFileSync('ffmpeg', [
  '-y',
  '-i', mp4Path,
  '-vf', 'fps=12,scale=640:-1:flags=lanczos,palettegen=max_colors=160:stats_mode=diff',
  '-update', '1',
  '-frames:v', '1',
  palPath,
], { stdio: 'pipe' });
execFileSync('ffmpeg', [
  '-y',
  '-i', mp4Path,
  '-i', palPath,
  '-lavfi', 'fps=12,scale=640:-1:flags=lanczos[x];[x][1:v]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle',
  gifPath,
], { stdio: 'pipe' });

// Stitch 2x2 G-Buffer Pipeline Breakdown image (Depth | Normals / Clay RT | Beauty RT) for README
const gridPath = path.join(MEDIA_DIR, 'gbuffer-grid.png');
execFileSync('ffmpeg', [
  '-y',
  '-i', path.join(MEDIA_DIR, 'gbuffer-depth.png'),
  '-i', path.join(MEDIA_DIR, 'gbuffer-normals.png'),
  '-i', path.join(MEDIA_DIR, 'gbuffer-clay.png'),
  '-i', path.join(MEDIA_DIR, 'gbuffer-beauty.png'),
  '-filter_complex', '[0:v]scale=640:360[a];[1:v]scale=640:360[b];[2:v]scale=640:360[c];[3:v]scale=640:360[d];[a][b]hstack[top];[c][d]hstack[bot];[top][bot]vstack',
  '-update', '1',
  '-frames:v', '1',
  gridPath,
], { stdio: 'pipe' });

for (const tmpName of ['gbuffer-depth.png', 'gbuffer-normals.png', 'gbuffer-clay.png', 'gbuffer-beauty.png']) {
  fs.rmSync(path.join(MEDIA_DIR, tmpName), { force: true });
}
fs.rmSync(FRAMES_DIR, { recursive: true, force: true });

const stats = fs.readdirSync(MEDIA_DIR).sort().map((f) => {
  const s = fs.statSync(path.join(MEDIA_DIR, f));
  return `${f}: ${(s.size / (1024 * 1024)).toFixed(2)} MB`;
});
console.log('MEDIA_FILES:\n' + stats.join('\n'));
