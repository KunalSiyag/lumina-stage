import 'fake-indexeddb/auto';
import { Blob as NodeBlob } from 'node:buffer';
import path from 'node:path';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { PNG } from 'pngjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../../src/shared/pipeline/workers', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../../../src/shared/pipeline/workers')>();
  const { inProcessPipelineClient: client } = await import('../../../fixtures/pipeline-worker');
  return { ...original, createPipelineClient: () => client() };
});
vi.mock('../../../../src/shared/export/workers', async () => {
  const { inProcessExportClient } = await import('../../../fixtures/export-worker');
  return { createExportClient: () => inProcessExportClient() };
});

import { GEMINI_ENDPOINT, getGeminiState, saveByokKey, setLedgerHook } from '../../../../src/shared/gemini';
import { rgbaHash } from '../../../../src/shared/image/hash';
import { createImage, type RgbaImage } from '../../../../src/shared/image/rgba';
import { deleteStudioDatabase, installLedgerStore, listLedger, listProjects, loadProject } from '../../../../src/shared/store';
import { TurnaroundPage } from '../../../../src/studio/pages/Turnaround';
import { useKeyStore } from '../../../../src/studio/state/keyStore';
import { resetTurnaroundGeneration } from '../../../../src/studio/turnaround/generationStore';
import { turnaroundAutomationSnapshot } from '../../../../src/studio/turnaround/turnaroundAutomation';
import { buildSampleTurnaround } from '../../../../src/studio/turnaround/turnaroundSample';
import { resetTurnaround } from '../../../../src/studio/turnaround/turnaroundStore';
import { inProcessPipelineClient, stubDemoFetch } from '../../../fixtures/pipeline-worker';
import { pngBytes, readPng } from '../../../fixtures/synthetic';
import { ARRAY_SHAPED_400, OBJECT_SHAPED_429, jsonResponse } from '../../shared/gemini/helpers';
import { resetStudio } from '../helpers';

type Snapshot = ReturnType<typeof turnaroundAutomationSnapshot>;
const studio = () => (window as unknown as { __studio: { turnaround: Snapshot } }).__studio.turnaround;
const ORDER = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const SENTINEL = 'contract-invalid-sentinel-key';
const anchorHash = rgbaHash(readPng(path.resolve(__dirname, '../../../../public/demo/fox-anchor.png')));

interface GoogleCall {
  url: string;
  init: RequestInit;
}

/** Serves `demo/*` from disk and answers Google with `answer`; any other URL fails loudly. */
function stubFetch(answer: () => Response) {
  const { fetchMock } = stubDemoFetch();
  const demo = fetchMock.getMockImplementation()!;
  const google: GoogleCall[] = [];
  const all: string[] = [];
  const wrapped = vi.fn((input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    all.push(url);
    if (url.startsWith('https://generativelanguage.googleapis.com/')) {
      google.push({ url, init: init ?? {} });
      return Promise.resolve(answer());
    }
    return demo(input);
  });
  vi.stubGlobal('fetch', wrapped);
  return { google, all };
}

function decodeBase64Png(data: string): RgbaImage {
  const png = PNG.sync.read(Buffer.from(data, 'base64'));
  return { width: png.width, height: png.height, data: new Uint8ClampedArray(png.data) };
}

async function renderAndChooseSample() {
  const user = userEvent.setup();
  render(<TurnaroundPage />);
  await waitFor(() => expect(screen.getByTestId('turnaround-status')).toHaveAttribute('data-status', 'ready'), { timeout: 20_000 });
  await user.click(await screen.findByTestId('turnaround-ref-sample'));
  await waitFor(() => expect(screen.getByTestId('turnaround-ref-selected')).toHaveAttribute('data-source', 'sample'), { timeout: 20_000 });
  return user;
}

beforeEach(async () => {
  resetStudio();
  vi.stubGlobal('Blob', NodeBlob);
  resetTurnaround();
  resetTurnaroundGeneration();
  await deleteStudioDatabase();
  installLedgerStore();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});

afterEach(() => {
  setLedgerHook(null);
  resetTurnaround();
  resetTurnaroundGeneration();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('Turnaround generation against the recorded Free-Tier 429', () => {
  it('sends one eight-direction request to the Interactions endpoint and surfaces HTTP 429 without retry or success', async () => {
    const { google } = stubFetch(() => jsonResponse(429, OBJECT_SHAPED_429));
    saveByokKey(SENTINEL);
    useKeyStore.setState({ present: true });
    const callsBefore = getGeminiState().calls;
    const user = await renderAndChooseSample();
    const sampleHashes = studio().views.map((view) => view.hash);
    expect(screen.getByTestId('turnaround-generate-request')).toHaveAttribute('data-directions', ORDER.join(','));

    await user.click(screen.getByTestId('turnaround-generate'));
    const banner = await screen.findByTestId('turnaround-generate-error', {}, { timeout: 20_000 });

    // Exactly one request, to the real endpoint, asking for eight directions.
    expect(google).toHaveLength(1);
    const [call] = google;
    expect(call!.url).toBe(GEMINI_ENDPOINT);
    expect(call!.url).toBe('https://generativelanguage.googleapis.com/v1beta/interactions');
    expect(call!.init.method).toBe('POST');
    expect(Object.keys(call!.init.headers as Record<string, string>).sort()).toEqual(['content-type', 'x-goog-api-key']);
    const body = JSON.parse(String(call!.init.body)) as {
      model: string;
      input: { type: string; text?: string; data?: string }[];
      response_format: Record<string, string>;
    };
    expect(body.model).toBe('gemini-nano-banana-3');
    expect(body.response_format).toMatchObject({ aspect_ratio: '8:1', image_size: '2K', background: 'transparent', mime_type: 'image/png' });
    const prompt = body.input.find((item) => item.type === 'text')!.text!;
    expect(prompt).toMatch(/exactly 8 full-body views/);
    ORDER.forEach((label, index) => expect(prompt).toContain(`${index + 1}. ${label} - `));
    const images = body.input.filter((item) => item.type === 'image');
    expect(images).toHaveLength(2);
    expect(await rgbaHash(decodeBase64Png(images[0]!.data!))).toBe(await anchorHash);
    const guide = decodeBase64Png(images[1]!.data!);
    expect([guide.width, guide.height]).toEqual([2048, 256]);

    // The rejection: HTTP 429 and Google's own quota message, no success anywhere.
    expect(banner).toHaveAttribute('data-kind', 'quota');
    expect(screen.getByTestId('turnaround-generate-error-meta')).toHaveTextContent('HTTP 429 · too_many_requests');
    const upstream = screen.getByTestId('turnaround-generate-error-upstream');
    expect(upstream).toHaveTextContent('Rate limit exceeded');
    expect(upstream).toHaveTextContent('limit: 0');
    expect(upstream).toHaveTextContent('Free Tier');
    expect(screen.getByTestId('turnaround-generation')).toHaveAttribute('data-status', 'failed');
    expect(screen.queryByTestId('turnaround-generate-success')).toBeNull();
    expect(screen.getByTestId('turnaround-generate')).toBeEnabled();

    const snap = studio();
    expect(snap.generation).toMatchObject({
      status: 'failed',
      attempts: 1,
      failure: { kind: 'quota', status: 429, code: 'too_many_requests', noPaidAccess: true },
      result: null,
    });
    expect(snap.generation.failure!.upstreamMessage).toContain('limit: 0');
    expect(snap.source).toMatchObject({ kind: 'sample' });
    expect(snap.views.map((view) => view.hash)).toEqual(sampleHashes);
    expect(snap.library).toMatchObject({ count: 0, items: [] });
    expect(await listProjects()).toEqual([]);

    const ledger = await listLedger();
    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toMatchObject({ operation: 'turnaround', imageSize: '2K', referenceCount: 2, httpStatus: 429, ok: false, chargedCostUsd: 0 });
    expect(getGeminiState().calls).toBe(callsBefore + 1);

    // Still one request after waiting: nothing retries.
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(google).toHaveLength(1);
    expect(studio().generation.status).toBe('failed');
  }, 60_000);
});

describe('Turnaround generation, other honest outcomes', () => {
  it('explains a missing key, sends nothing and leaves the sample usable', async () => {
    const { google } = stubFetch(() => jsonResponse(500, {}));
    const callsBefore = getGeminiState().calls;
    const user = await renderAndChooseSample();
    const sampleHashes = studio().views.map((view) => view.hash);

    await user.click(screen.getByTestId('turnaround-generate'));
    const banner = await screen.findByTestId('turnaround-generate-error');
    expect(banner).toHaveAttribute('data-kind', 'missing_key');
    expect(screen.getByTestId('turnaround-generate-error-message')).toHaveTextContent(/needs a Google Gemini API key/);
    expect(screen.getByTestId('turnaround-generate-error-message')).toHaveTextContent(/Nothing was sent to Google/);
    expect(screen.queryByTestId('turnaround-generate-error-meta')).toBeNull();
    expect(google).toHaveLength(0);
    expect(getGeminiState().calls).toBe(callsBefore);
    expect(await listLedger()).toEqual([]);
    expect(studio()).toMatchObject({ source: { kind: 'sample' }, generation: { status: 'failed', failure: { kind: 'missing_key' } }, library: { count: 0 } });
    expect(studio().views.map((view) => view.hash)).toEqual(sampleHashes);

    await user.click(screen.getByTestId('turnaround-next'));
    expect(screen.getByTestId('turnaround-direction')).toHaveTextContent('NE');
  }, 60_000);

  it('shows the API-key error from an invalid key once and never echoes the key', async () => {
    const { google } = stubFetch(() => jsonResponse(400, ARRAY_SHAPED_400));
    saveByokKey(SENTINEL);
    useKeyStore.setState({ present: true });
    const user = await renderAndChooseSample();

    await user.click(screen.getByTestId('turnaround-generate'));
    const banner = await screen.findByTestId('turnaround-generate-error', {}, { timeout: 20_000 });
    expect(banner).toHaveAttribute('data-kind', 'auth');
    expect(screen.getByTestId('turnaround-generate-error-meta')).toHaveTextContent('HTTP 400 · API_KEY_INVALID');
    expect(within(banner).getByTestId('turnaround-generate-error-message')).toHaveTextContent(/API key not valid/);
    expect(google).toHaveLength(1);
    expect(document.body.textContent).not.toContain(SENTINEL);
    expect(JSON.stringify(studio())).not.toContain(SENTINEL);
    expect(studio()).toMatchObject({ source: { kind: 'sample' }, generation: { status: 'failed' }, library: { count: 0 } });
    expect(await listProjects()).toEqual([]);
  }, 60_000);
});

/** Lays the eight sample views side by side in viewer order with clear gaps, like a well-behaved sheet. */
async function viewerOrderSheet(): Promise<{ png: Uint8Array; hashes: string[] }> {
  const client = inProcessPipelineClient();
  const set = await buildSampleTurnaround({ client });
  client.terminate();
  const gap = 40;
  const { w, h } = set.cell;
  const sheet = createImage(8 * (w + gap), h + 2 * gap);
  set.views.forEach((view, index) => {
    for (let y = 0; y < h; y += 1) {
      const from = y * w * 4;
      const to = ((y + gap) * sheet.width + index * (w + gap) + gap / 2) * 4;
      sheet.data.set(view.image.data.subarray(from, from + w * 4), to);
    }
  });
  return { png: pngBytes(sheet), hashes: set.views.map((view) => view.hash) };
}

function interaction(png: Uint8Array) {
  return {
    id: 'v1_turnaround',
    status: 'completed',
    steps: [{ type: 'model_output', content: [{ type: 'image', mime_type: 'image/png', data: Buffer.from(png).toString('base64') }] }],
  };
}

describe('Turnaround ingestion and saving (unit test of the save path with a locally built sheet)', () => {
  it('slices a returned eight-view sheet, saves it as a project and shows it in the viewer', async () => {
    let sheet: Awaited<ReturnType<typeof viewerOrderSheet>> | null = null;
    const { google } = stubFetch(() => jsonResponse(200, interaction(sheet!.png)));
    sheet = await viewerOrderSheet();
    saveByokKey(SENTINEL);
    useKeyStore.setState({ present: true });
    const user = await renderAndChooseSample();

    await user.click(screen.getByTestId('turnaround-generate'));
    await waitFor(() => expect(screen.getByTestId('turnaround-generation')).toHaveAttribute('data-status', 'succeeded'), { timeout: 30_000 });
    expect(google).toHaveLength(1);

    const snap = studio();
    const projectId = snap.generation.result!.projectId;
    expect(snap.source).toMatchObject({ kind: 'generated', projectId, sheetDirections: ORDER });
    expect(snap.views.map((view) => view.direction)).toEqual(ORDER);
    expect(snap.views.map((view) => view.hash)).toEqual(sheet.hashes);
    expect(snap.library).toMatchObject({ count: 1, items: [{ id: projectId }] });
    expect(screen.getByTestId('turnaround-generate-success')).toHaveAttribute('data-project-id', projectId);

    const loaded = await loadProject(projectId);
    expect(loaded!.missingAssetIds).toEqual([]);
    const project = loaded!.project;
    expect(project.clips).toHaveLength(1);
    expect(project.clips[0]!.frameAssetIds).toHaveLength(8);
    expect(project.settings.turnaround).toMatchObject({ directions: ORDER, reference: { source: 'sample' } });
    const ledger = await listLedger({ projectId });
    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toMatchObject({ operation: 'turnaround', ok: true });

    // Reopening the saved turnaround gives the same eight views.
    await user.click(screen.getByTestId('turnaround-show-sample'));
    await waitFor(() => expect(studio().source).toMatchObject({ kind: 'sample' }), { timeout: 20_000 });
    await user.click(screen.getByTestId(`turnaround-library-open-${projectId}`));
    await waitFor(() => expect(studio().source).toMatchObject({ kind: 'generated', projectId }), { timeout: 20_000 });
    expect(studio().views.map((view) => view.hash)).toEqual(sheet.hashes);
  }, 90_000);

  it('saves nothing when the returned image does not hold eight separate views', async () => {
    const tiny = new PNG({ width: 64, height: 16 });
    for (let x = 4; x < 12; x += 1) for (let y = 2; y < 14; y += 1) tiny.data.set([200, 40, 40, 255], (y * 64 + x) * 4);
    const png = new Uint8Array(PNG.sync.write(tiny));
    stubFetch(() => jsonResponse(200, interaction(png)));
    saveByokKey(SENTINEL);
    useKeyStore.setState({ present: true });
    const user = await renderAndChooseSample();

    await user.click(screen.getByTestId('turnaround-generate'));
    const banner = await screen.findByTestId('turnaround-generate-error', {}, { timeout: 20_000 });
    expect(banner).toHaveTextContent(/1 figure/);
    expect(studio()).toMatchObject({ source: { kind: 'sample' }, generation: { status: 'failed', result: null }, library: { count: 0 } });
    expect(screen.getByTestId('turnaround-generate-returned')).toBeInTheDocument();
    expect(await listProjects()).toEqual([]);
  }, 60_000);

  it('keeps the paid bytes downloadable when the returned sheet cannot be decoded, and saves nothing', async () => {
    // Signature + IHDR survive, the rest of the stream does not: a paid answer this browser cannot read.
    const undecodable = pngBytes(createImage(100, 100)).slice(0, 33);
    const { google } = stubFetch(() => jsonResponse(200, interaction(undecodable)));
    saveByokKey(SENTINEL);
    useKeyStore.setState({ present: true });
    const user = await renderAndChooseSample();
    const sampleHashes = studio().views.map((view) => view.hash);

    await user.click(screen.getByTestId('turnaround-generate'));
    const banner = await screen.findByTestId('turnaround-generate-error', {}, { timeout: 20_000 });

    // The failure stays honest: one request was sent, Google answered, this browser cannot read the bytes.
    expect(google).toHaveLength(1);
    expect(banner).toHaveAttribute('data-kind', 'no_image');
    expect(screen.getByTestId('turnaround-generate-error-message')).toHaveTextContent(/Google returned an image this browser could not read/);
    expect(screen.getByTestId('turnaround-generate-error-message')).toHaveTextContent(/Nothing was saved; you can download what came back/);
    expect(screen.getByTestId('turnaround-generation')).toHaveAttribute('data-status', 'failed');
    expect(screen.queryByTestId('turnaround-generate-success')).toBeNull();

    // What was paid for stays downloadable, exactly as with the unusable-sheet and too-large guards.
    expect(screen.getByTestId('turnaround-generate-returned')).toHaveTextContent('Download what Google returned (100×100)');
    expect(studio().generation).toMatchObject({
      status: 'failed',
      result: null,
      returned: { width: 100, height: 100, figures: 0, mimeType: 'image/png', byteLength: 33 },
    });

    // Nothing was saved: the viewer keeps the sample and no project exists.
    expect(studio().source).toMatchObject({ kind: 'sample' });
    expect(studio().views.map((view) => view.hash)).toEqual(sampleHashes);
    expect(studio().library).toMatchObject({ count: 0, items: [] });
    expect(await listProjects()).toEqual([]);

    // The ledger keeps exactly the entry the answered call wrote; the local decode failure changes nothing.
    const ledger = await listLedger();
    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toMatchObject({ operation: 'turnaround', ok: true, httpStatus: 200, chargedCostUsd: 0.0538 });
  }, 60_000);
});
