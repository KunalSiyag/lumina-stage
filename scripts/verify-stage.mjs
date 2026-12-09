import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = '/home/kunalsiyag/code/experiments/lumina-stage';
const OUT_DIR = '/tmp/lumina-verify';
fs.mkdirSync(OUT_DIR, { recursive: true });

const PORT = 5193;
const CDP_PORT = 9333;

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitForHttp(url, timeoutMs = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try {
      const r = await fetch(url);
      if (r.ok) return;
    } catch {}
    await sleep(200);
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
      throw new Error(`Eval exception: ${r.exceptionDetails.text} ${r.exceptionDetails.exception?.description || ''}`);
    }
    return r.result?.value;
  }
  async screenshot(outPath) {
    const { data } = await this.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(outPath, Buffer.from(data, 'base64'));
  }
  close() {
    try { this.ws?.close(); } catch {}
  }
}

const server = spawn('./node_modules/.bin/vite', ['--host', '127.0.0.1', '--port', String(PORT), '--strictPort'], {
  cwd: ROOT,
  stdio: ['ignore', 'pipe', 'pipe'],
});
server.stderr.on('data', (d) => console.error('VITE_ERR:', String(d).trim()));

const chrome = spawn('/usr/bin/google-chrome', [
  '--headless=new',
  `--remote-debugging-port=${CDP_PORT}`,
  '--window-size=1280,720',
  '--force-device-scale-factor=1',
  '--use-gl=angle',
  '--use-angle=gl',
  '--enable-webgl',
  '--ignore-gpu-blocklist',
  '--no-sandbox',
  '--disable-dev-shm-usage',
  '--user-data-dir=/tmp/lumina-chrome-verify',
  'about:blank',
], { stdio: ['ignore', 'pipe', 'pipe'] });

const errors = [];
const warnings = [];
let cdp = null;

try {
  await waitForHttp(`http://127.0.0.1:${PORT}/`);
  await waitForHttp(`http://127.0.0.1:${CDP_PORT}/json/list`);

  const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
  const pageTarget = targets.find((t) => t.type === 'page') || targets[0];
  cdp = new CDPClient(pageTarget.webSocketDebuggerUrl);
  await cdp.connect();

  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Log.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 1280, height: 720, deviceScaleFactor: 1, mobile: false,
  });

  cdp.on('Runtime.consoleAPICalled', (p) => {
    const txt = (p.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
    if (p.type === 'error') errors.push(`console.error: ${txt}`);
    else if (p.type === 'warning') warnings.push(`console.warn: ${txt}`);
  });
  cdp.on('Runtime.exceptionThrown', (p) => {
    errors.push(`exception: ${p.exceptionDetails?.text} ${p.exceptionDetails?.exception?.description || ''}`);
  });
  cdp.on('Log.entryAdded', (p) => {
    if (p.entry?.level === 'error') errors.push(`log.error: ${p.entry.text}`);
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

  const glInfo = await cdp.eval(`(() => {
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
  console.log('GL_INFO:', JSON.stringify(glInfo));

  // 1. Full UI on Nordic Winter Chalet
  await cdp.eval(`window.__stage.renderNow(1.0)`);
  await sleep(150);
  await cdp.screenshot(path.join(OUT_DIR, '01-ui-chalet.png'));

  // 2. Chalet A/B Split Wipe + 2.39:1 CinemaScope
  await cdp.eval(`window.__stage.showGizmos(false); window.__stage.setInspector(false); window.__stage.setSplit(true, 0.5); window.__stage.setScope(true); window.__stage.renderNow(1.5)`);
  await sleep(150);
  await cdp.screenshot(path.join(OUT_DIR, '02-chalet-split.png'));

  // 3. Brutalist Gallery (Moonlit Gallery rig, clean view, shallow DoF)
  await cdp.eval(`(async () => { window.__stage.setSplit(false); window.__stage.setScope(false); window.__stage.setClean(true); await window.__stage.loadSet('brutalist-gallery'); window.__stage.setOptics({ aperture: 0.42 }); window.__stage.renderNow(2.0); })()`);
  await sleep(180);
  await cdp.screenshot(path.join(OUT_DIR, '03-gallery-moonlit.png'));

  // 4. 1948 Noir Office (Venetian Blinds gobo + Noir B&W LUT)
  await cdp.eval(`(async () => { await window.__stage.loadSet('noir-office'); window.__stage.setClean(true); window.__stage.renderNow(2.5); })()`);
  await sleep(180);
  await cdp.screenshot(path.join(OUT_DIR, '04-noir-blinds.png'));

  // 5. Factory Cyber Atelier (Cyber Neon rig, slight orbit parallax)
  await cdp.eval(`(async () => { await window.__stage.loadSet('neon-atelier'); window.__stage.setClean(true); const b = window.__stage.getBounds(); window.__stage.setCam([0.45, 0.14, -0.35], [0, 0, -b.zMed], 34); window.__stage.renderNow(3.0); })()`);
  await sleep(180);
  await cdp.screenshot(path.join(OUT_DIR, '05-cyber-atelier.png'));

  // 6. Buffer Inspector checks on Winter Chalet: Clay + Normals + Depth
  await cdp.eval(`(async () => { await window.__stage.loadSet('winter-chalet'); window.__stage.setClean(false); window.__stage.showGizmos(false); window.__stage.setInspector(true, 'raytracing'); window.__stage.setViewMode(1); window.__stage.renderNow(3.5); })()`);
  await sleep(150);
  await cdp.screenshot(path.join(OUT_DIR, '06-chalet-clay-rt.png'));

  await cdp.eval(`window.__stage.setInspector(false); window.__stage.setViewMode(2); window.__stage.renderNow(3.8)`);
  await sleep(120);
  await cdp.screenshot(path.join(OUT_DIR, '07-chalet-depth.png'));

  await cdp.eval(`window.__stage.setViewMode(3); window.__stage.renderNow(4.0)`);
  await sleep(120);
  await cdp.screenshot(path.join(OUT_DIR, '08-chalet-normals.png'));

  // 7. Check Gemini NB3 proxy endpoint & modal open
  const proxyResp = await (await fetch(`http://127.0.0.1:${PORT}/api/gemini-status`)).json();
  console.log('PROXY_STATUS:', JSON.stringify(proxyResp));

  console.log('ERRORS:', JSON.stringify(errors));
  console.log('WARNINGS:', JSON.stringify(warnings));
  if (errors.length > 0) {
    process.exitCode = 1;
  }
} finally {
  cdp?.close();
  chrome.kill('SIGTERM');
  server.kill('SIGTERM');
}
