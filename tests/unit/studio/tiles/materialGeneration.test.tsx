import 'fake-indexeddb/auto';
import { Blob as NodeBlob } from 'node:buffer';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encode } from 'fast-png';

vi.mock('../../../../src/shared/pipeline/workers', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../../../src/shared/pipeline/workers')>();
  const { inProcessPipelineClient: client } = await import('../../../fixtures/pipeline-worker');
  return { ...original, createPipelineClient: () => client() };
});

import { GEMINI_ENDPOINT, getGeminiState, saveByokKey, setLedgerHook } from '../../../../src/shared/gemini';
import { createImage } from '../../../../src/shared/image/rgba';
import { deleteStudioDatabase, installLedgerStore, listLedger } from '../../../../src/shared/store';
import { TilesPage } from '../../../../src/studio/pages/Tiles';
import { useKeyStore } from '../../../../src/studio/state/keyStore';
import { resetTiles } from '../../../../src/studio/tiles/tilesStore';
import { tilesSnapshot } from '../../../../src/studio/tiles/tilesAutomation';
import { stubDemoFetch } from '../../../fixtures/pipeline-worker';
import { pngBytes } from '../../../fixtures/synthetic';
import { ARRAY_SHAPED_400, OBJECT_SHAPED_429, jsonResponse } from '../../shared/gemini/helpers';
import { resetStudio } from '../helpers';

type Snapshot = ReturnType<typeof tilesSnapshot>;
const studioTiles = () => (window as unknown as { __studio: { tiles: Snapshot } }).__studio.tiles;
const SENTINEL = 'contract-invalid-sentinel-key';

interface GoogleCall {
  url: string;
  init: RequestInit;
}

/** Serves `demo/*` from disk and answers Google with `answer`; any other URL fails loudly. */
function stubFetch(answer: () => Response) {
  const { fetchMock } = stubDemoFetch();
  const demo = fetchMock.getMockImplementation()!;
  const google: GoogleCall[] = [];
  const wrapped = vi.fn((input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith('https://generativelanguage.googleapis.com/')) {
      google.push({ url, init: init ?? {} });
      return Promise.resolve(answer());
    }
    return demo(input);
  });
  vi.stubGlobal('fetch', wrapped);
  return { google };
}

/** A material that wraps by construction: every channel is a whole number of periods per axis. */
function seamlessMaterialPng(size = 256): Uint8Array {
  const image = createImage(size, size);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const wave = Math.sin((2 * Math.PI * x) / size) * Math.cos((2 * Math.PI * y) / size);
      const ripple = 0.5 + 0.5 * Math.cos((2 * Math.PI * (x + 2 * y)) / (size / 2));
      const i = (y * size + x) * 4;
      image.data[i] = Math.round(128 + 60 * wave);
      image.data[i + 1] = Math.round(96 + 48 * ripple);
      image.data[i + 2] = Math.round(150 - 40 * wave * ripple);
      image.data[i + 3] = 255;
    }
  }
  return pngBytes(image);
}

function interaction(png: Uint8Array) {
  return {
    id: 'v1_tile_material',
    status: 'completed',
    steps: [{ type: 'model_output', content: [{ type: 'image', mime_type: 'image/png', data: Buffer.from(png).toString('base64') }] }],
  };
}

async function renderReady() {
  render(<TilesPage />);
  await waitFor(() => expect(screen.getByTestId('tiles-status')).toHaveAttribute('data-status', 'ready'), { timeout: 20_000 });
  await waitFor(() => expect(screen.getByTestId('tiles-composed')).toHaveAttribute('data-status', 'ready'), { timeout: 20_000 });
}

beforeEach(async () => {
  resetStudio();
  vi.stubGlobal('Blob', NodeBlob);
  resetTiles();
  await deleteStudioDatabase();
  installLedgerStore();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});

afterEach(() => {
  setLedgerHook(null);
  resetTiles();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('Material generation against the recorded Free-Tier 429', () => {
  it('sends one seamless-material request and surfaces HTTP 429 without retry or success', async () => {
    const { google } = stubFetch(() => jsonResponse(429, OBJECT_SHAPED_429));
    saveByokKey(SENTINEL);
    useKeyStore.setState({ present: true });
    const callsBefore = getGeminiState().calls;
    await renderReady();
    const sampleSheetHash = studioTiles().composed!.sheetHash;
    const sampleMaterialHash = studioTiles().material!.hash;

    await userEvent.setup().click(screen.getByTestId('tiles-generate'));
    const banner = await screen.findByTestId('tiles-generate-error', {}, { timeout: 20_000 });

    // Exactly one request, to the real endpoint, describing one seamless square material.
    expect(google).toHaveLength(1);
    const [call] = google;
    expect(call!.url).toBe(GEMINI_ENDPOINT);
    expect(call!.url).toBe('https://generativelanguage.googleapis.com/v1beta/interactions');
    expect(call!.init.method).toBe('POST');
    expect(Object.keys(call!.init.headers as Record<string, string>).sort()).toEqual(['content-type', 'x-goog-api-key']);
    const body = JSON.parse(String(call!.init.body)) as {
      model: string;
      store: boolean;
      input: { type: string; text?: string }[];
      generation_config: { thinking_level: string };
      response_format: Record<string, string>;
    };
    expect(body.model).toBe('gemini-nano-banana-3');
    expect(body.store).toBe(false);
    expect(body.input).toHaveLength(1);
    expect(body.input[0]!.type).toBe('text');
    expect(body.input[0]!.text).toContain('seamless tileable');
    expect(body.input[0]!.text).toContain('wraps perfectly in every direction');
    expect(body.generation_config).toEqual({ thinking_level: 'medium' });
    expect(body.response_format).toEqual({
      type: 'image',
      background: 'opaque',
      mime_type: 'image/png',
      aspect_ratio: '1:1',
      image_size: '1K',
    });

    // The rejection: HTTP 429 and Google's own quota message, no success anywhere.
    expect(banner).toHaveAttribute('data-kind', 'quota');
    expect(screen.getByTestId('tiles-generate-error-meta')).toHaveTextContent('HTTP 429 · too_many_requests');
    const upstream = screen.getByTestId('tiles-generate-error-upstream');
    expect(upstream).toHaveTextContent('Rate limit exceeded');
    expect(upstream).toHaveTextContent('limit: 0');
    expect(upstream).toHaveTextContent('Free Tier');
    expect(screen.getByTestId('tiles-generation')).toHaveAttribute('data-status', 'failed');
    expect(screen.queryByTestId('tiles-generate-success')).toBeNull();
    expect(screen.getByTestId('tiles-generate')).toBeEnabled();

    const snap = studioTiles();
    expect(snap.generation).toMatchObject({
      status: 'failed',
      attempts: 1,
      failure: { kind: 'quota', status: 429, code: 'too_many_requests', noPaidAccess: true },
      result: null,
    });
    expect(snap.generation.request).toMatchObject({ operation: 'tile', imageSize: '1K', referenceCount: 0 });
    // The sample, its composed set and the painter are untouched.
    expect(snap.material).toMatchObject({ source: 'sample', hash: sampleMaterialHash });
    expect(snap.composed!.sheetHash).toBe(sampleSheetHash);
    expect(snap.painter.cells).toEqual([]);

    const ledger = await listLedger();
    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toMatchObject({ operation: 'tile', imageSize: '1K', referenceCount: 0, httpStatus: 429, ok: false, chargedCostUsd: 0 });
    expect(getGeminiState().calls).toBe(callsBefore + 1);

    // Still one request after waiting: nothing retries.
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(google).toHaveLength(1);
    expect(studioTiles().generation.status).toBe('failed');
  }, 60_000);
});

describe('Material generation, other honest outcomes', () => {
  it('explains a missing key, sends nothing and leaves the sample usable', async () => {
    const { google } = stubFetch(() => jsonResponse(500, {}));
    const callsBefore = getGeminiState().calls;
    await renderReady();
    const sampleSheetHash = studioTiles().composed!.sheetHash;

    await userEvent.setup().click(screen.getByTestId('tiles-generate'));
    const banner = await screen.findByTestId('tiles-generate-error');
    expect(banner).toHaveAttribute('data-kind', 'missing_key');
    expect(screen.getByTestId('tiles-generate-error-message')).toHaveTextContent(/needs a Google Gemini API key/);
    expect(screen.getByTestId('tiles-generate-error-message')).toHaveTextContent(/Nothing was sent to Google/);
    expect(screen.queryByTestId('tiles-generate-error-meta')).toBeNull();
    expect(google).toHaveLength(0);
    expect(getGeminiState().calls).toBe(callsBefore);
    expect(await listLedger()).toEqual([]);
    expect(studioTiles().material).toMatchObject({ source: 'sample' });
    expect(studioTiles().composed!.sheetHash).toBe(sampleSheetHash);
    expect(studioTiles().generation).toMatchObject({ status: 'failed', failure: { kind: 'missing_key' } });
  }, 60_000);

  it('shows the API-key error from an invalid key once and never echoes the key', async () => {
    const { google } = stubFetch(() => jsonResponse(400, ARRAY_SHAPED_400));
    saveByokKey(SENTINEL);
    useKeyStore.setState({ present: true });
    await renderReady();

    await userEvent.setup().click(screen.getByTestId('tiles-generate'));
    const banner = await screen.findByTestId('tiles-generate-error', {}, { timeout: 20_000 });
    expect(banner).toHaveAttribute('data-kind', 'auth');
    expect(screen.getByTestId('tiles-generate-error-meta')).toHaveTextContent('HTTP 400 · API_KEY_INVALID');
    expect(banner).toHaveTextContent(/API key not valid/);
    expect(google).toHaveLength(1);
    expect(document.body.textContent).not.toContain(SENTINEL);
    expect(JSON.stringify(studioTiles())).not.toContain(SENTINEL);
    expect(studioTiles().material).toMatchObject({ source: 'sample' });
    expect(studioTiles().generation).toMatchObject({ status: 'failed', failure: { kind: 'auth', status: 400, code: 'API_KEY_INVALID' } });
  }, 60_000);

  it('refuses to send an empty description and says so honestly', async () => {
    const { google } = stubFetch(() => jsonResponse(200, interaction(seamlessMaterialPng())));
    await renderReady();
    await userEvent.setup().clear(screen.getByTestId('tiles-prompt'));

    await userEvent.setup().click(screen.getByTestId('tiles-generate'));
    const banner = await screen.findByTestId('tiles-generate-error');
    expect(banner).toHaveAttribute('data-kind', 'local');
    expect(banner).toHaveTextContent(/Describe the material you want first/);
    expect(google).toHaveLength(0);
    expect(studioTiles().generation).toMatchObject({ status: 'failed', attempts: 1 });
    expect(await listLedger()).toEqual([]);
  }, 60_000);
});

describe('Material ingestion (unit test of the result wiring with a locally built material)', () => {
  it('adopts a returned material, re-measures the wrap, recomposes locally and keeps the sample one click away', async () => {
    const png = seamlessMaterialPng(256);
    const { google } = stubFetch(() => jsonResponse(200, interaction(png)));
    saveByokKey(SENTINEL);
    useKeyStore.setState({ present: true });
    await renderReady();
    const sampleSheetHash = studioTiles().composed!.sheetHash;

    const user = userEvent.setup();
    await user.clear(screen.getByTestId('tiles-prompt'));
    await user.type(screen.getByTestId('tiles-prompt'), 'weathered blue flagstones');
    await user.click(screen.getByTestId('tiles-generate'));

    await waitFor(() => expect(screen.getByTestId('tiles-generation')).toHaveAttribute('data-status', 'succeeded'), { timeout: 30_000 });
    expect(google).toHaveLength(1);

    const snap = studioTiles();
    expect(snap.generation.result).toMatchObject({ width: 256, height: 256, seamless: true });
    expect(snap.generation.result!.horizontalRatio).toBeCloseTo(snap.seam!.horizontal.ratio, 10);
    expect(snap.generation.result!.verticalRatio).toBeCloseTo(snap.seam!.vertical.ratio, 10);
    expect(Number.isFinite(snap.generation.result!.horizontalRatio)).toBe(true);

    // The material in the forge is the returned one, and the sheet was composed from it locally.
    expect(snap.material).toMatchObject({ source: 'generated', name: 'weathered blue flagstones', width: 256, height: 256 });
    expect(snap.composed).toMatchObject({ layout: 'corner', tileSize: 32, tileCount: 16, sheetWidth: 128, sheetHeight: 128 });
    expect(snap.composed!.sheetHash).not.toBe(sampleSheetHash);
    expect(snap.painter.cells).toEqual([]);
    expect(screen.getByTestId('tiles-material-kind')).toHaveTextContent('GENERATED · NB3');

    const ledger = await listLedger();
    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toMatchObject({ operation: 'tile', ok: true, httpStatus: 200, chargedCostUsd: 0.0336 });

    // The generated set downloads too, and the file matches the new composition.
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:material');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    await user.click(screen.getByTestId('tiles-download-corner-png'));
    await waitFor(() => expect(screen.getByTestId('tiles-export-result')).toHaveAttribute('data-verified', 'true'), { timeout: 20_000 });
    expect(studioTiles().export.last).toMatchObject({ layout: 'corner', kind: 'png', name: 'tiles.png', sheetWidth: 128, sheetHeight: 128 });

    // One click returns to the bundled sample.
    await user.click(screen.getByTestId('tiles-material-sample'));
    await waitFor(() => expect(studioTiles().material).toMatchObject({ source: 'sample', id: 'tile-cobble' }), { timeout: 20_000 });
    expect(studioTiles().composed!.sheetHash).toBe(sampleSheetHash);
  }, 90_000);

  it('keeps the sample when the returned material cannot be tiled at the chosen size, and offers the bytes', async () => {
    const image = createImage(100, 100);
    for (let i = 0; i < image.data.length; i += 4) image.data.set([90, 60, 160, 255], i);
    const png = pngBytes(image);
    stubFetch(() => jsonResponse(200, interaction(png)));
    saveByokKey(SENTINEL);
    useKeyStore.setState({ present: true });
    await renderReady();
    const sampleSheetHash = studioTiles().composed!.sheetHash;

    await userEvent.setup().click(screen.getByTestId('tiles-generate'));
    const banner = await screen.findByTestId('tiles-generate-error', {}, { timeout: 20_000 });
    expect(banner).toHaveAttribute('data-kind', 'local');
    expect(banner).toHaveTextContent(/does not divide into 32px tiles/);
    expect(screen.getByTestId('tiles-generate-returned')).toBeInTheDocument();
    expect(studioTiles().material).toMatchObject({ source: 'sample' });
    expect(studioTiles().composed!.sheetHash).toBe(sampleSheetHash);
    expect(studioTiles().generation.returned).toMatchObject({ width: 100, height: 100, mimeType: 'image/png' });
  }, 60_000);

  it('keeps the paid bytes downloadable when the returned material cannot be decoded, and adopts nothing', async () => {
    // Signature + IHDR survive, the rest of the stream does not: a paid answer this browser cannot read.
    const undecodable = pngBytes(createImage(100, 100)).slice(0, 33);
    const { google } = stubFetch(() => jsonResponse(200, interaction(undecodable)));
    saveByokKey(SENTINEL);
    useKeyStore.setState({ present: true });
    await renderReady();
    const sampleSheetHash = studioTiles().composed!.sheetHash;

    await userEvent.setup().click(screen.getByTestId('tiles-generate'));
    const banner = await screen.findByTestId('tiles-generate-error', {}, { timeout: 20_000 });

    // The failure stays honest: the request was sent, Google answered, this browser cannot read it.
    expect(banner).toHaveAttribute('data-kind', 'no_image');
    expect(screen.getByTestId('tiles-generate-error-message')).toHaveTextContent(/Google returned an image this browser could not read/);
    expect(screen.getByTestId('tiles-generate-error-message')).toHaveTextContent(/Nothing was adopted; you can download what came back/);
    expect(screen.getByTestId('tiles-generation')).toHaveAttribute('data-status', 'failed');
    expect(google).toHaveLength(1);

    // What was paid for stays downloadable, exactly as with the too-large and non-divisible guards.
    expect(screen.getByTestId('tiles-generate-returned')).toBeInTheDocument();
    expect(screen.getByTestId('tiles-generate-returned')).toHaveTextContent('Download what Google returned (100×100)');
    const snap = studioTiles();
    expect(snap.generation).toMatchObject({
      status: 'failed',
      result: null,
      returned: { width: 100, height: 100, mimeType: 'image/png', byteLength: 33 },
    });

    // Nothing was adopted: the sample set and the painter are untouched.
    expect(snap.material).toMatchObject({ source: 'sample' });
    expect(snap.composed!.sheetHash).toBe(sampleSheetHash);
    expect(snap.painter.cells).toEqual([]);

    // The ledger keeps exactly the entry the answered call wrote; the local failure changes nothing.
    const ledger = await listLedger();
    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toMatchObject({ operation: 'tile', ok: true, httpStatus: 200, chargedCostUsd: 0.0336 });
  }, 60_000);

  it('characterizes the too-large guard: fails honestly, adopts nothing and still offers the bytes', async () => {
    // 4097 x 4097 is one row over the 4096 x 4096 this forge reads; a uniform gray plane keeps
    // the payload cheap while the decode still produces the full oversized RGBA image.
    const oversized = encode({ width: 4097, height: 4097, data: new Uint8Array(4097 * 4097), depth: 8, channels: 1 });
    stubFetch(() => jsonResponse(200, interaction(oversized)));
    saveByokKey(SENTINEL);
    useKeyStore.setState({ present: true });
    await renderReady();
    const sampleSheetHash = studioTiles().composed!.sheetHash;

    await userEvent.setup().click(screen.getByTestId('tiles-generate'));
    const banner = await screen.findByTestId('tiles-generate-error', {}, { timeout: 60_000 });
    expect(banner).toHaveAttribute('data-kind', 'local');
    expect(screen.getByTestId('tiles-generate-error-message')).toHaveTextContent(/larger than this forge reads/);
    expect(screen.getByTestId('tiles-generation')).toHaveAttribute('data-status', 'failed');
    expect(screen.getByTestId('tiles-generate-returned')).toBeInTheDocument();
    const snap = studioTiles();
    expect(snap.generation).toMatchObject({
      status: 'failed',
      result: null,
      returned: { width: 4097, height: 4097, mimeType: 'image/png' },
    });
    expect(snap.material).toMatchObject({ source: 'sample' });
    expect(snap.composed!.sheetHash).toBe(sampleSheetHash);
    expect(snap.painter.cells).toEqual([]);
    const ledger = await listLedger();
    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toMatchObject({ operation: 'tile', ok: true, httpStatus: 200, chargedCostUsd: 0.0336 });
  }, 120_000);
});
