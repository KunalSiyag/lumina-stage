import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = '/tmp/lumina-verify-v2';
fs.mkdirSync(OUT_DIR, { recursive: true });

const PORT = 5193;
const CDP_PORT = 9333;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForHttp(url, timeoutMs = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try { const r = await fetch(url); if (r.ok) return; } catch {}
    await sleep(200);
  }
  throw new Error(`Timed out waiting for ${url}`);
}

class CDPClient {
  constructor(wsUrl) { this.wsUrl = wsUrl; this.id = 1; this.pending = new Map(); this.handlers = new Map(); }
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
  on(method, fn) { if (!this.handlers.has(method)) this.handlers.set(method, []); this.handlers.get(method).push(fn); }
  send(method, params = {}) {
    const id = this.id++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(`Eval error: ${r.exceptionDetails.text} ${r.exceptionDetails.exception?.description || ''}`);
    return r.result?.value;
  }
  async screenshot(outPath) {
    await this.eval(`new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))`);
    const { data } = await this.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(outPath, Buffer.from(data, 'base64'));
  }
  close() { try { this.ws?.close(); } catch {} }
}

const server = spawn('./node_modules/.bin/vite', ['--host', '127.0.0.1', '--port', String(PORT), '--strictPort'], {
  cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'],
});
const chrome = spawn('/usr/bin/google-chrome', [
  '--headless=new', `--remote-debugging-port=${CDP_PORT}`, '--window-size=1280,720',
  '--force-device-scale-factor=1', '--use-gl=angle', '--use-angle=gl', '--enable-webgl',
  '--ignore-gpu-blocklist', '--no-sandbox', '--disable-dev-shm-usage',
  '--user-data-dir=/tmp/lumina-chrome-v2', 'about:blank',
], { stdio: ['ignore', 'pipe', 'pipe'] });

const errors = [];
const warnings = [];
let cdp = null;

try {
  await waitForHttp(`http://127.0.0.1:${PORT}/stage.html`);
  await waitForHttp(`http://127.0.0.1:${CDP_PORT}/json/list`);
  const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
  const page = targets.find((t) => t.type === 'page') || targets[0];
  cdp = new CDPClient(page.webSocketDebuggerUrl);
  await cdp.connect();
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Log.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });

  cdp.on('Runtime.consoleAPICalled', (p) => {
    const txt = (p.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
    if (p.type === 'error') errors.push(`console.error: ${txt}`);
    else if (p.type === 'warning') warnings.push(`console.warn: ${txt}`);
  });
  cdp.on('Runtime.exceptionThrown', (p) => errors.push(`exception: ${p.exceptionDetails?.text} ${p.exceptionDetails?.exception?.description || ''}`));
  cdp.on('Log.entryAdded', (p) => { if (p.entry?.level === 'error') errors.push(`log.error: ${p.entry.text}`); });

  await cdp.send('Page.navigate', { url: `http://127.0.0.1:${PORT}/stage.html` });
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
  await cdp.eval(`window.__stage.pauseLoop(true); window.__stage.setSway(false);`);

  const info = await cdp.eval(`(() => {
    const c = document.getElementById('stage-canvas');
    const gl = c.getContext('webgl2');
    const dbg = gl?.getExtension('WEBGL_debug_renderer_info');
    return {
      webgl2: Boolean(gl),
      renderer: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : 'unknown',
      sets: window.__stage.sets.map(s => s.id),
      bounds: window.__stage.getBounds(),
    };
  })()`);
  console.log('GL_INFO:', JSON.stringify(info));

  // 1. Full UI on Alpine Chalet (check topbar spacing with 5 sets + 6 buffer modes!)
  await cdp.eval(`window.__stage.renderNow(1.0)`);
  await cdp.screenshot(path.join(OUT_DIR, '01-alpine-ui.png'));

  // 2. Alpine Chalet DRAMATIC 3D PARALLAX SWOOP (sideways +0.42m, forward -0.45m)
  await cdp.eval(`(() => {
    const b = window.__stage.getBounds();
    window.__stage.setClean(true);
    window.__stage.setCam([0.42, 0.08, -0.45], [0, -0.04, -b.heroPivot], 38.5);
    window.__stage.renderNow(1.4);
  })()`);
  await cdp.screenshot(path.join(OUT_DIR, '02-alpine-3d-swoop.png'));

  // 3. Alpine Chalet 3D MESH WIREFRAME VIEW (orbit sideways to prove true 3D sculpted depth!)
  await cdp.eval(`(() => {
    const b = window.__stage.getBounds();
    window.__stage.setViewMode(5);
    window.__stage.setCam([-0.62, 0.20, -0.42], [0, -0.05, -b.heroPivot], 39);
    window.__stage.renderNow(1.8);
  })()`);
  await cdp.screenshot(path.join(OUT_DIR, '03-alpine-3d-mesh.png'));

  // 4. Venetian Mirror Colonnade (3D parallax swoop + reflections + bokeh)
  await cdp.eval(`(async () => {
    window.__stage.setViewMode(0);
    await window.__stage.loadSet('venetian-palazzo');
    const b = window.__stage.getBounds();
    window.__stage.setClean(true);
    window.__stage.setScope(true);
    window.__stage.setOptics({ aperture: 0.36, focusDist: b.heroPivot });
    window.__stage.setCam([-0.34, 0.06, -0.42], [0, -0.03, -b.heroPivot], 39);
    window.__stage.renderNow(2.2);
  })()`);
  await cdp.screenshot(path.join(OUT_DIR, '04-venetian-3d.png'));

  // 5. 1948 Noir Detective Study (Venetian Blinds gobo + 3D parallax past foreground trench coat!)
  await cdp.eval(`(async () => {
    await window.__stage.loadSet('noir-detective');
    const b = window.__stage.getBounds();
    window.__stage.setClean(true);
    window.__stage.setScope(true);
    window.__stage.setCam([0.32, 0.05, -0.36], [0, -0.03, -b.heroPivot], 38);
    window.__stage.renderNow(2.6);
  })()`);
  await cdp.screenshot(path.join(OUT_DIR, '05-noir-3d.png'));

  // 6. Factory Cyber Atelier (Orbiting Magenta/Cyan lights + full Droid bust framing!)
  await cdp.eval(`(async () => {
    await window.__stage.loadSet('cyber-foundry');
    const b = window.__stage.getBounds();
    window.__stage.setClean(true);
    window.__stage.setScope(true);
    window.__stage.setCam([-0.34, 0.08, -0.32], [0, 0.26, -b.heroPivot], 39.5);
    window.__stage.renderNow(3.0);
  })()`);
  await cdp.screenshot(path.join(OUT_DIR, '06-cyber-3d.png'));

  // 7. Kyoto Cedar Pavilion (Golden Hour dappled gobo + deep 3D parallax past hinoki pillars & koi pond!)
  await cdp.eval(`(async () => {
    await window.__stage.loadSet('kyoto-pavilion');
    const b = window.__stage.getBounds();
    window.__stage.setClean(true);
    window.__stage.setScope(true);
    window.__stage.setCam([0.36, 0.08, -0.40], [0, -0.04, -b.heroPivot], 39);
    window.__stage.renderNow(3.4);
  })()`);
  await cdp.screenshot(path.join(OUT_DIR, '07-kyoto-3d.png'));

  console.log('ERRORS:', JSON.stringify(errors));
  console.log('WARNINGS:', JSON.stringify(warnings));
  if (errors.length > 0) process.exitCode = 1;
} finally {
  cdp?.close();
  chrome.kill('SIGTERM');
  server.kill('SIGTERM');
}
