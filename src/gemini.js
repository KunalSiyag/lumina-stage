// Direct Google Gemini Nano Banana 3 (v1beta/interactions) browser client for LuminaStage.
// Zero fal.ai dependencies.

const DIRECT_URL = 'https://generativelanguage.googleapis.com/v1beta/interactions';
const MODEL = 'gemini-nano-banana-3';

export const NB3_PROMPTS = {
  plate: (subject) =>
    `${subject}. Wide architectural cinema plate looking straight into the room, soft balanced studio lighting without harsh baked shadows, crisp 3D depth layering, photorealistic film set, 16:9, no text, no watermark.`,
  depth:
    '[TASK: MONOCULAR_METRIC_DEPTH] Produce a pixel-aligned metric depth map registered 1:1 to this image, using a continuous rainbow gradient for true distance in meters (black 0m, red 0.8m, orange 1.3m, yellow 1.8m, green 3.2m, cyan 5.3m, blue 8.7m, violet 11.6m, magenta 16.5m, white infinity), sharp silhouettes, smooth planar gradients, zero textures or shadows.',
  normals:
    '[TASK: SURFACE_NORMAL_ESTIMATION] Produce a 1:1 camera-space surface normal map (+X right, +Y up, +Z toward camera): camera-facing light blue (128,128,255), upward light green (128,255,128), downward purple (128,0,128), right-facing pink (255,128,128), left-facing teal (0,128,128). Preserve crisp planes and curves, strip lighting and textures.',
};

export async function checkGeminiProxy() {
  try {
    const res = await fetch('/api/gemini-status');
    if (!res.ok) return { proxy: false, hasServerKey: false };
    const j = await res.json();
    return { proxy: true, hasServerKey: Boolean(j.hasServerKey), model: j.model || MODEL };
  } catch {
    return { proxy: false, hasServerKey: false };
  }
}

const REQUEST_TIMEOUT_MS = 300_000;

// Google answers with {error:{message,...}} (quota) or [{error:{message,...}}] (invalid key).
function errorMessage(text) {
  try {
    const body = JSON.parse(text);
    const error = (Array.isArray(body) ? body[0] : body)?.error;
    const message = typeof error === 'string' ? error : error?.message;
    if (message) return message;
  } catch {}
  return text.slice(0, 260);
}

async function callGemini({ apiKey, useProxy, payload }) {
  const url = useProxy ? '/api/gemini-interactions' : DIRECT_URL;
  // Direct browser calls must send only these two headers: any other one (for example
  // Api-Revision) fails Google's CORS preflight. The dev proxy adds its own server-side.
  const headers = { 'Content-Type': 'application/json' };
  if (apiKey) headers['x-goog-api-key'] = apiKey.trim();
  let res, text;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    text = await res.text();
  } catch (err) {
    if (err?.name === 'TimeoutError') {
      throw new Error(`Gemini request timed out after ${REQUEST_TIMEOUT_MS / 1000} s.`, { cause: err });
    }
    throw err;
  }
  if (!res.ok) throw new Error(`Gemini ${res.status}: ${errorMessage(text)}`);
  const json = JSON.parse(text);
  for (const step of json.steps || []) {
    if (step?.type !== 'model_output') continue;
    for (const item of step.content || []) {
      if (item?.type === 'image' && item?.data) {
        return { data: item.data, mime: item.mime_type || 'image/png' };
      }
    }
  }
  if (json.output_image?.data) {
    return { data: json.output_image.data, mime: json.output_image.mime_type || 'image/png' };
  }
  throw new Error('Gemini returned no image output.');
}

export async function generateCinemaSet({ prompt, sourceDataUrl, apiKey, useProxy, onProgress }) {
  let base64, mime = 'image/png';
  if (sourceDataUrl) {
    const m = sourceDataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
    if (!m) throw new Error('Invalid source image data URL.');
    mime = m[1];
    base64 = m[2];
    onProgress?.('Using uploaded plate…');
  } else {
    onProgress?.('Generating neutral cinema plate via Gemini NB3…');
    const out = await callGemini({
      apiKey, useProxy,
      payload: {
        model: MODEL,
        input: NB3_PROMPTS.plate(prompt),
        generation_config: { thinking_level: 'medium' },
        response_format: { type: 'image', aspect_ratio: '16:9', mime_type: 'image/png', image_size: '1K' },
      },
    });
    base64 = out.data; mime = out.mime;
  }

  const colorUrl = `data:${mime};base64,${base64}`;
  onProgress?.('Extracting metric depth & surface normals in parallel…');

  const askMap = (text) => callGemini({
    apiKey, useProxy,
    payload: {
      model: MODEL,
      input: [
        { type: 'image', mime_type: mime, data: base64 },
        { type: 'text', text },
      ],
      generation_config: { thinking_level: 'high' },
      response_format: { type: 'image', aspect_ratio: '16:9', mime_type: 'image/png', image_size: '1K' },
    },
  });

  const [dOut, nOut] = await Promise.all([askMap(NB3_PROMPTS.depth), askMap(NB3_PROMPTS.normals)]);
  return {
    color: colorUrl,
    depth: `data:${dOut.mime};base64,${dOut.data}`,
    normals: `data:${nOut.mime};base64,${nOut.data}`,
  };
}
