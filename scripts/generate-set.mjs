#!/usr/bin/env node
// Generate a custom LuminaStage 3D film set directly via Google Gemini Nano Banana 3
// (v1beta/interactions, model: gemini-nano-banana-3) — zero fal.ai dependencies.
//
// Usage:
//   GEMINI_API_KEY=... npm run generate -- --name "Art Deco Lobby" --prompt "An Art Deco hotel lobby..."
//   GEMINI_API_KEY=... npm run generate -- --name "My Living Room" --image ./photo.jpg

import fs from 'node:fs';
import path from 'node:path';

const API_URL = 'https://generativelanguage.googleapis.com/v1beta/interactions';
const MODEL = 'gemini-nano-banana-3';

const PROMPTS = {
  set: (subject) =>
    `${subject}. Wide architectural cinema plate looking straight into the room, balanced neutral soft lighting with no harsh baked shadows, crisp geometric depth layering, photorealistic film set photograph, 16:9, no text, no watermark.`,
  depth:
    '[TASK: MONOCULAR_METRIC_DEPTH] Produce a pixel-aligned metric depth map registered 1:1 to this image, using a continuous rainbow gradient for distance in meters (black 0m, red 0.8m, orange 1.3m, yellow 1.8m, green 3.2m, cyan 5.3m, blue 8.7m, violet 11.6m, magenta 16.5m, white infinity), smooth planar gradients and crisp silhouettes, zero original colors or shadows.',
  normals:
    '[TASK: SURFACE_NORMAL_ESTIMATION] Produce a 1:1 camera-space surface normal map (+X right, +Y up, +Z toward camera; R=(1+nx)/2, G=(1+ny)/2, B=(1+nz)/2): camera-facing light blue (128,128,255), up light green (128,255,128), down purple (128,0,128), right-facing pink (255,128,128), left-facing teal (0,128,128). Preserve crisp planes and curves, strip lighting and textures.',
};

function parseArgs(argv) {
  const args = { aspect: '16:9', size: '1K', rig: 'golden' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--name') args.name = argv[++i];
    else if (a === '--id') args.id = argv[++i];
    else if (a === '--prompt') args.prompt = argv[++i];
    else if (a === '--image') args.image = argv[++i];
    else if (a === '--rig') args.rig = argv[++i];
    else if (a === '--aspect') args.aspect = argv[++i];
    else if (a === '--size') args.size = argv[++i];
  }
  return args;
}

async function callGemini(apiKey, payload) {
  const res = await fetch(API_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey,
      'Api-Revision': '2026-05-20',
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(300_000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Gemini HTTP ${res.status}: ${text.slice(0, 300)}`);
  const json = JSON.parse(text);
  for (const step of json.steps || []) {
    if (step?.type !== 'model_output') continue;
    for (const item of step.content || []) {
      if (item?.type === 'image' && item?.data) return Buffer.from(item.data, 'base64');
    }
  }
  if (json.output_image?.data) return Buffer.from(json.output_image.data, 'base64');
  throw new Error('No image returned from Gemini Nano Banana 3.');
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) { console.error('Missing GEMINI_API_KEY.'); process.exit(1); }
  if (!args.prompt && !args.image) { console.error('Provide --prompt "..." or --image path'); process.exit(1); }

  const name = args.name || 'Custom Cinema Set';
  const id = (args.id || name).toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || `set-${Date.now()}`;
  const setsRoot = path.resolve(process.cwd(), 'public/sets');
  const outDir = path.join(setsRoot, id);
  fs.mkdirSync(outDir, { recursive: true });

  let colorBuf, mime = 'image/png', colorFile = 'color.png';
  if (args.image) {
    colorBuf = fs.readFileSync(args.image);
    if (/\.jpe?g$/i.test(args.image)) { mime = 'image/jpeg'; colorFile = 'color.jpg'; }
    console.log(`[1/2] Loaded local plate: ${args.image}`);
  } else {
    console.log(`[1/2] Generating neutral film plate with ${MODEL}...`);
    colorBuf = await callGemini(apiKey, {
      model: MODEL,
      input: PROMPTS.set(args.prompt),
      generation_config: { thinking_level: 'medium' },
      response_format: { type: 'image', aspect_ratio: args.aspect, mime_type: 'image/png', image_size: args.size },
    });
  }
  fs.writeFileSync(path.join(outDir, colorFile), colorBuf);

  const runMap = (prompt) => callGemini(apiKey, {
    model: MODEL,
    input: [
      { type: 'image', mime_type: mime, data: colorBuf.toString('base64') },
      { type: 'text', text: prompt },
    ],
    generation_config: { thinking_level: 'high' },
    response_format: { type: 'image', aspect_ratio: args.aspect, mime_type: 'image/png', image_size: args.size },
  });

  console.log('[2/2] Generating metric depth & surface normal maps...');
  const [depthBuf, normBuf] = await Promise.all([runMap(PROMPTS.depth), runMap(PROMPTS.normals)]);
  fs.writeFileSync(path.join(outDir, 'depth.png'), depthBuf);
  fs.writeFileSync(path.join(outDir, 'normals.png'), normBuf);

  const manifestPath = path.join(setsRoot, 'manifest.json');
  const manifest = fs.existsSync(manifestPath) ? JSON.parse(fs.readFileSync(manifestPath, 'utf8')) : { sets: [] };
  const entry = {
    id, name,
    description: args.prompt || 'Imported custom cinema plate',
    defaultRig: args.rig,
    depthMode: 'rainbow',
    fov: 40,
    files: { color: colorFile, depth: 'depth.png', normals: 'normals.png' },
  };
  const idx = manifest.sets.findIndex((s) => s.id === id);
  if (idx >= 0) manifest.sets[idx] = entry; else manifest.sets.push(entry);
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
  console.log(`Saved "${name}" -> public/sets/${id}/`);
}

main().catch((e) => { console.error(e); process.exit(1); });
