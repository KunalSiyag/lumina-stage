import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import fs from 'node:fs';
import path from 'node:path';

const GEMINI_INTERACTIONS_URL = 'https://generativelanguage.googleapis.com/v1beta/interactions';

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function luminaGeminiPlugin() {
  return {
    name: 'lumina-stage-gemini-proxy',
    configureServer(server) {
      server.middlewares.use('/api/gemini-status', (req, res) => {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({
          hasServerKey: Boolean(process.env.GEMINI_API_KEY),
          model: 'gemini-nano-banana-3',
          endpoint: GEMINI_INTERACTIONS_URL,
        }));
      });

      server.middlewares.use('/api/gemini-interactions', async (req, res) => {
        if (req.method !== 'POST') {
          res.statusCode = 405;
          res.end(JSON.stringify({ error: 'Method not allowed' }));
          return;
        }
        try {
          const apiKey = req.headers['x-goog-api-key'] || process.env.GEMINI_API_KEY;
          if (!apiKey) {
            res.statusCode = 401;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({
              error: 'Missing GEMINI_API_KEY. Paste your Google Gemini API key or start Vite with GEMINI_API_KEY set.',
            }));
            return;
          }
          const body = await readBody(req);
          const upstream = await fetch(GEMINI_INTERACTIONS_URL, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-goog-api-key': String(apiKey),
              'Api-Revision': '2026-05-20',
            },
            body,
            signal: AbortSignal.timeout(330_000),
          });
          const text = await upstream.text();
          res.statusCode = upstream.status;
          res.setHeader('Content-Type', upstream.headers.get('content-type') || 'application/json');
          res.end(text);
        } catch (err) {
          res.statusCode = 502;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
        }
      });

      server.middlewares.use('/api/save-set', async (req, res) => {
        if (req.method !== 'POST') {
          res.statusCode = 405;
          res.end(JSON.stringify({ error: 'Method not allowed' }));
          return;
        }
        try {
          const payload = JSON.parse(await readBody(req));
          const rawName = String(payload.name || 'Custom Stage').trim() || 'Custom Stage';
          const slug = String(payload.id || rawName)
            .toLowerCase()
            .replace(/[^a-z0-9_-]+/g, '-')
            .replace(/^-+|-+$/g, '') || `set-${Date.now()}`;

          const setsRoot = path.resolve(process.cwd(), 'public/sets');
          const outDir = path.join(setsRoot, slug);
          fs.mkdirSync(outDir, { recursive: true });

          // main.js posts the maps as `images`; `maps` is still accepted.
          const images = payload.images ?? payload.maps;
          const files = {};
          for (const key of ['color', 'depth', 'normals', 'roughness']) {
            const dataUrl = images?.[key];
            if (!dataUrl || typeof dataUrl !== 'string') continue;
            const m = dataUrl.match(/^data:image\/([a-zA-Z0-9.+-]+);base64,(.+)$/);
            const ext = m && /jpe?g/i.test(m[1]) ? 'jpg' : 'png';
            const b64 = m ? m[2] : dataUrl;
            const filename = `${key}.${ext}`;
            fs.writeFileSync(path.join(outDir, filename), Buffer.from(b64, 'base64'));
            files[key] = filename;
          }

          const manifestPath = path.join(setsRoot, 'manifest.json');
          const manifest = fs.existsSync(manifestPath)
            ? JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
            : { sets: [] };
          const entry = {
            id: slug,
            name: rawName,
            description: payload.description || 'Generated via Google Gemini Nano Banana 3',
            defaultRig: payload.defaultRig || 'golden',
            depthMode: payload.depthMode || 'rainbow',
            fov: Number(payload.fov) || 40,
            files,
          };
          const idx = manifest.sets.findIndex((s) => s.id === slug);
          if (idx >= 0) manifest.sets[idx] = entry;
          else manifest.sets.push(entry);
          fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');

          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ ok: true, entry }));
        } catch (err) {
          res.statusCode = 500;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
        }
      });
    },
  };
}

export default defineConfig({
  base: './',
  // 'mpa' disables the SPA fallback so unknown paths 404 in dev and in `vite preview`, like a static host.
  appType: 'mpa',
  plugins: [react(), luminaGeminiPlugin()],
  build: {
    rollupOptions: {
      input: { index: 'index.html', stage: 'stage.html' },
    },
  },
  server: { port: 5190, strictPort: true },
});
