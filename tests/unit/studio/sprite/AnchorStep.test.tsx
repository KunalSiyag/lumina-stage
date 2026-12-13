import 'fake-indexeddb/auto';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLedgerHook, type LedgerEntry } from '../../../../src/shared/gemini';
import { App } from '../../../../src/studio/App';
import { registerShellAutomation } from '../../../../src/studio/shell';
import { useSprite } from '../../../../src/studio/sprite/spriteStore';
import { stubDemoFetch } from '../../../fixtures/pipeline-worker';
import { blank, fillRect, pngBytes, readPng } from '../../../fixtures/synthetic';
import { OBJECT_SHAPED_429, jsonResponse } from '../../shared/gemini/helpers';
import { resetStudio } from '../helpers';

vi.mock('../../../../src/shared/pipeline/workers', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../../../src/shared/pipeline/workers')>();
  const { inProcessPipelineClient: client } = await import('../../../fixtures/pipeline-worker');
  return { ...original, createPipelineClient: () => client() };
});

const GOOGLE = 'https://generativelanguage.googleapis.com/v1beta/interactions';
const SENTINEL = 'contract-invalid-sentinel-key';
const FIGURE_PATH = path.resolve(__dirname, '../../../fixtures/upload/anchor-figure.png');

type Studio = Record<string, unknown>;
type SpriteView = ReturnType<typeof import('../../../../src/studio/sprite/snapshots').spriteSnapshot>;
const studio = () => (window as unknown as { __studio: Studio }).__studio;
const sprite = () => studio().sprite as SpriteView;

let ledger: LedgerEntry[];

function stubCanvas() {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ putImageData: vi.fn() } as unknown as CanvasRenderingContext2D);
  if (typeof ImageData === 'undefined') {
    vi.stubGlobal(
      'ImageData',
      class {
        constructor(
          readonly data: Uint8ClampedArray,
          readonly width: number,
          readonly height: number,
        ) {}
      },
    );
  }
}

/** Serves demo files like the keyless stub and sends Google calls to `google`. */
function stubFetch(google: (init: RequestInit) => Promise<Response> = () => Promise.reject(new Error('Google must not be called'))) {
  const { fetchMock: demo, urls } = stubDemoFetch();
  const serveDemo = demo.getMockImplementation()!;
  const googleCalls: { url: string; init: RequestInit }[] = [];
  const fetchMock = vi.fn((input: string | URL | Request, init?: RequestInit) => {
    if (String(input) === GOOGLE) {
      googleCalls.push({ url: String(input), init: init ?? {} });
      return google(init ?? {});
    }
    return serveDemo(input);
  });
  vi.stubGlobal('fetch', fetchMock);
  return { fetchMock, googleCalls, urls };
}

function figureFile(name = 'anchor-figure.png'): File {
  return new File([new Uint8Array(fs.readFileSync(FIGURE_PATH))], name, { type: 'image/png' });
}

function sha256(image: { data: Uint8ClampedArray }): string {
  return crypto.createHash('sha256').update(image.data).digest('hex');
}

function pngBase64(): string {
  const image = blank(8, 8);
  fillRect(image, 2, 1, 4, 6, [200, 60, 40, 255]);
  return Buffer.from(pngBytes(image)).toString('base64');
}

function interaction(data: string) {
  return { id: 'v1_ok', status: 'completed', steps: [{ type: 'model_output', content: [{ type: 'image', data, mime_type: 'image/png' }] }] };
}

async function chooseSample() {
  await userEvent.click(screen.getByTestId('anchor-sample'));
  await waitFor(() => expect(screen.getByTestId('anchor-preview')).toHaveAttribute('data-kind', 'candidate'), { timeout: 20_000 });
}

async function approveSample() {
  await chooseSample();
  await userEvent.click(screen.getByTestId('anchor-approve'));
  expect(screen.getByTestId('anchor-preview')).toHaveAttribute('data-kind', 'approved');
}

beforeEach(() => {
  resetStudio();
  registerShellAutomation();
  stubCanvas();
  ledger = [];
  setLedgerHook((entry) => {
    ledger.push(entry);
  });
  window.location.hash = '#/sprites';
});

afterEach(() => {
  setLedgerHook(null);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('sprite wizard shell', () => {
  it('opens on the anchor step with the six steps, a project id and an empty preview', async () => {
    stubFetch();
    render(<App />);
    expect(await screen.findByTestId('page-sprites')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Sprite Generator');
    const steps = within(screen.getByTestId('wizard-steps'));
    expect(steps.getAllByRole('listitem')).toHaveLength(6);
    expect(screen.getByTestId('wizard-step-anchor')).toHaveAttribute('data-state', 'current');
    expect(within(screen.getByTestId('wizard-step-anchor')).getByRole('button')).toHaveAttribute('aria-current', 'step');
    expect(screen.getByTestId('wizard-step-strips')).toHaveAttribute('data-state', 'upcoming');
    expect(screen.getByTestId('anchor-preview')).toHaveAttribute('data-kind', 'empty');
    expect(screen.getByTestId('sprite-project-id')).toHaveTextContent(useSprite.getState().projectId);
    expect(studio().project).toMatchObject({ id: useSprite.getState().projectId, kind: 'sprite', clipCount: 0, saved: false });
    expect(sprite()).toMatchObject({ step: 'anchor', anchor: { approved: null, approvedCount: 0, candidate: null } });
  });

  it('names a project in the link that is not open instead of pretending to open it', async () => {
    stubFetch();
    window.location.hash = '#/sprites/proj-elsewhere';
    render(<App />);
    expect(await screen.findByTestId('tool-project-id')).toHaveTextContent('proj-elsewhere');
    expect(screen.getByTestId('sprite-route-notice')).toBeInTheDocument();
    expect(screen.getByTestId('sprite-project-id')).not.toHaveTextContent('proj-elsewhere');
  });
});

describe('starting over', () => {
  it('forgets the anchor, the generation attempts and the project id', async () => {
    stubFetch();
    render(<App />);
    await screen.findByTestId('page-sprites');
    expect(screen.getByTestId('sprite-reset')).toBeDisabled();
    await userEvent.click(screen.getByTestId('anchor-generate'));
    await screen.findByTestId('anchor-error');
    await approveSample();
    const before = sprite().projectId;

    await userEvent.click(screen.getByTestId('sprite-reset'));
    expect(sprite().projectId).not.toBe(before);
    expect(sprite().anchor).toMatchObject({ approved: null, approvedCount: 0, approvals: 0, candidate: null, generation: { status: 'idle', attempts: 0, failure: null } });
    expect(screen.getByTestId('anchor-preview')).toHaveAttribute('data-kind', 'empty');
    expect(screen.queryByTestId('anchor-error')).toBeNull();
  }, 30_000);
});

describe('standalone sample anchor', () => {
  it('stages the Fox Mechanic anchor, shows its alpha and approves it with no network call to Google', async () => {
    const { googleCalls, urls } = stubFetch();
    render(<App />);
    await screen.findByTestId('page-sprites');
    await chooseSample();

    const meta = sprite().anchor.candidate!;
    expect(meta).toMatchObject({ source: 'sample', sampleId: 'fox-anchor', width: 702, height: 768 });
    expect(meta.stats.transparent).toBeGreaterThan(0);
    expect(meta.stats.opaque).toBeGreaterThan(0);
    expect(meta.stats.transparent + meta.stats.partial + meta.stats.opaque).toBe(702 * 768);
    expect(screen.getByTestId('anchor-state')).toHaveTextContent('Not approved yet');
    expect(screen.getByTestId('anchor-preview')).toHaveAttribute('data-hash', meta.hash);
    expect(sprite().anchor.approved).toBeNull();

    await userEvent.click(screen.getByTestId('anchor-approve'));
    expect(screen.getByTestId('anchor-state')).toHaveTextContent('Approved');
    expect(sprite().anchor).toMatchObject({ approvedCount: 1, approvals: 1, candidate: null, approved: { source: 'sample', hash: meta.hash } });
    expect(googleCalls).toEqual([]);
    expect(urls).toContain('demo/fox-anchor.png');
    expect(urls.some((url) => url.includes('googleapis'))).toBe(false);
  }, 30_000);
});

describe('uploaded anchor', () => {
  it('decodes the PNG exactly, reports both transparent and opaque pixels and approves it keylessly', async () => {
    const { googleCalls } = stubFetch();
    render(<App />);
    await screen.findByTestId('page-sprites');
    await userEvent.upload(screen.getByTestId('anchor-upload'), figureFile());
    await waitFor(() => expect(screen.getByTestId('anchor-preview')).toHaveAttribute('data-kind', 'candidate'));

    const expected = readPng(FIGURE_PATH);
    const candidate = sprite().anchor.candidate!;
    expect(candidate).toMatchObject({ source: 'upload', fileName: 'anchor-figure.png', width: 256, height: 384 });
    expect(candidate.hash).toBe(sha256(expected));
    expect(candidate.stats).toMatchObject({ transparent: 78650, partial: 1096, opaque: 18558 });
    expect(screen.getByTestId('anchor-meta-alpha')).toHaveTextContent('78,650 empty · 1,096 soft · 18,558 solid');
    expect(screen.getByTestId('anchor-meta-size')).toHaveTextContent('256 × 384');

    await userEvent.click(screen.getByTestId('anchor-approve'));
    expect(sprite().anchor).toMatchObject({ approvedCount: 1, approved: { source: 'upload', hash: candidate.hash } });
    expect(googleCalls).toEqual([]);
  });

  it('refuses a file that is not an image with a reason and keeps everything else as it was', async () => {
    stubFetch();
    render(<App />);
    await screen.findByTestId('page-sprites');
    await approveSample();
    const kept = sprite().anchor.approved!.hash;

    const user = userEvent.setup({ applyAccept: false });
    await user.upload(screen.getByTestId('anchor-upload'), new File(['not a picture'], 'notes.txt', { type: 'text/plain' }));
    const alert = await screen.findByTestId('anchor-import-error');
    expect(alert).toHaveTextContent('notes.txt could not be read as an image');
    expect(sprite().anchor.importError).toContain('notes.txt');
    expect(sprite().anchor.approved!.hash).toBe(kept);
    expect(sprite().anchor.candidate).toBeNull();
    await userEvent.click(screen.getByTestId('anchor-import-error-dismiss'));
    expect(screen.queryByTestId('anchor-import-error')).toBeNull();
  }, 30_000);

  it('warns, without blocking, when the picture has no transparency', async () => {
    stubFetch();
    const opaque = blank(8, 8);
    fillRect(opaque, 0, 0, 8, 8, [10, 200, 30, 255]);
    render(<App />);
    await screen.findByTestId('page-sprites');
    await userEvent.upload(screen.getByTestId('anchor-upload'), new File([new Uint8Array(pngBytes(opaque))], 'flat.png', { type: 'image/png' }));
    const warnings = await screen.findAllByTestId('anchor-warning');
    expect(warnings[0]).toHaveTextContent('no transparent pixels');
    expect(warnings[1]).toHaveTextContent('reaches the edge');
    expect(screen.getByTestId('anchor-approve')).toBeEnabled();
  });

  it('does not allow approving an image with nothing visible', async () => {
    stubFetch();
    render(<App />);
    await screen.findByTestId('page-sprites');
    await userEvent.upload(screen.getByTestId('anchor-upload'), new File([new Uint8Array(pngBytes(blank(8, 8)))], 'empty.png', { type: 'image/png' }));
    await screen.findByTestId('anchor-warning');
    expect(screen.getByTestId('anchor-warning')).toHaveTextContent('Nothing in this image is visible');
    expect(screen.getByTestId('anchor-approve')).toBeDisabled();
  });
});

describe('approval and replacement', () => {
  it('keeps the approved anchor visible while a replacement waits, then holds exactly one anchor', async () => {
    stubFetch();
    render(<App />);
    await screen.findByTestId('page-sprites');
    await approveSample();
    const first = sprite().anchor.approved!;

    await userEvent.upload(screen.getByTestId('anchor-upload'), figureFile());
    await waitFor(() => expect(screen.getByTestId('anchor-preview')).toHaveAttribute('data-kind', 'candidate'));
    expect(screen.getByTestId('anchor-approved')).toHaveAttribute('data-hash', first.hash);
    expect(screen.getByTestId('anchor-approve')).toHaveTextContent('Approve and replace the anchor');
    expect(sprite().anchor.approved!.hash).toBe(first.hash);

    await userEvent.click(screen.getByTestId('anchor-discard'));
    expect(screen.getByTestId('anchor-preview')).toHaveAttribute('data-kind', 'approved');
    expect(sprite().anchor.approved!.hash).toBe(first.hash);

    await userEvent.upload(screen.getByTestId('anchor-upload'), figureFile());
    await waitFor(() => expect(screen.getByTestId('anchor-preview')).toHaveAttribute('data-kind', 'candidate'));
    await userEvent.click(screen.getByTestId('anchor-approve'));

    const after = sprite().anchor;
    expect(after.approvedCount).toBe(1);
    expect(after.approvals).toBe(2);
    expect(after.approved).toMatchObject({ source: 'upload' });
    expect(after.approved!.hash).not.toBe(first.hash);
    expect(after.approved!.assetId).not.toBe(first.assetId);
    expect(screen.queryByTestId('anchor-approved')).toBeNull();
    expect(sprite().projectId).toBe(useSprite.getState().projectId);
  }, 30_000);
});

describe('full sample project', () => {
  it('fills the wizard with the Fox Mechanic anchor, idle, walk and jump and takes over the sample project id', async () => {
    const { googleCalls } = stubFetch();
    render(<App />);
    await screen.findByTestId('page-sprites');
    const before = useSprite.getState().projectId;
    await userEvent.click(screen.getByTestId('anchor-sample-project'));
    expect(await screen.findByTestId('anchor-busy')).toHaveTextContent('Slicing and aligning');
    await waitFor(() => expect(sprite().origin).toBe('sample-project'), { timeout: 25_000 });

    expect(sprite().projectId).not.toBe(before);
    expect(sprite().projectId).toBe((studio().project as { id: string }).id);
    expect(sprite().anchor).toMatchObject({ approvedCount: 1, approved: { source: 'sample-project', sampleId: 'fox-anchor' } });
    expect(sprite().clips.map((clip) => [clip.name, clip.frameCount, clip.fps])).toEqual([
      ['idle', 4, 8],
      ['walk', 4, 12],
      ['jump', 1, 12],
    ]);
    expect(sprite().strip!.sources).toHaveLength(2);
    expect(studio().project).toMatchObject({ name: 'Fox Mechanic sample', clipCount: 3, frameCount: 9 });
    expect(screen.getByTestId('sprite-project-origin')).toHaveTextContent(/sample/i);
    expect(screen.getByTestId('anchor-preview')).toHaveAttribute('data-kind', 'approved');
    expect(googleCalls).toEqual([]);
  }, 40_000);
});

describe('real generation without a key', () => {
  it('answers at once with honest guidance, sends nothing, never spins and leaves the sample path open', async () => {
    const { googleCalls } = stubFetch();
    render(<App />);
    await screen.findByTestId('page-sprites');
    await userEvent.click(screen.getByTestId('anchor-generate'));

    const error = await screen.findByTestId('anchor-error');
    expect(error).toHaveAttribute('data-kind', 'missing_key');
    expect(screen.getByTestId('anchor-error-message')).toHaveTextContent('none is saved in this browser. Nothing was sent to Google.');
    expect(screen.queryByTestId('anchor-error-meta')).toBeNull();
    expect(screen.queryByTestId('anchor-generating')).toBeNull();
    expect(screen.getByTestId('anchor-generation')).toHaveAttribute('data-status', 'failed');
    expect(screen.getByTestId('anchor-generate')).toBeEnabled();
    expect(screen.queryByTestId('anchor-regenerate')).toBeNull();
    expect(googleCalls).toEqual([]);
    expect(sprite().anchor.generation).toMatchObject({ busy: false, status: 'failed', attempts: 1, failure: { kind: 'missing_key', status: null } });
    expect(ledger).toEqual([]);

    expect(within(error).getByTestId('anchor-error-key')).toBeInTheDocument();
    expect(within(error).getByTestId('anchor-error-library')).toHaveAttribute('href', '#/samples');

    await userEvent.click(within(error).getByTestId('anchor-error-sample'));
    await waitFor(() => expect(screen.getByTestId('anchor-preview')).toHaveAttribute('data-kind', 'candidate'), { timeout: 20_000 });
    expect(screen.queryByTestId('anchor-error')).toBeNull();
    await userEvent.click(screen.getByTestId('anchor-approve'));
    expect(sprite().anchor.approvedCount).toBe(1);
    expect(googleCalls).toEqual([]);
  }, 30_000);

  it('does not send an empty prompt', async () => {
    const { googleCalls } = stubFetch();
    localStorage.setItem('lumina.geminiKey', SENTINEL);
    render(<App />);
    await screen.findByTestId('page-sprites');
    await userEvent.clear(screen.getByTestId('anchor-prompt'));
    await userEvent.click(screen.getByTestId('anchor-generate'));
    expect(screen.getByTestId('anchor-prompt-notice')).toHaveTextContent('Describe the character first. Nothing was sent.');
    expect(googleCalls).toEqual([]);
    expect(sprite().anchor.generation.attempts).toBe(0);
  });
});

describe('real generation with a zero-quota key', () => {
  it('posts once for Generate and once for Regenerate, shows the quota text, never retries and keeps the approved anchor', async () => {
    const { googleCalls } = stubFetch(() => Promise.resolve(jsonResponse(429, OBJECT_SHAPED_429)));
    localStorage.setItem('lumina.geminiKey', SENTINEL);
    render(<App />);
    await screen.findByTestId('page-sprites');
    await approveSample();
    const kept = sprite().anchor.approved!;
    const projectId = sprite().projectId;

    expect(screen.queryByTestId('anchor-regenerate')).toBeNull();
    await userEvent.type(screen.getByTestId('anchor-prompt'), ' with a lantern');
    await userEvent.click(screen.getByTestId('anchor-generate'));
    const error = await screen.findByTestId('anchor-error');

    expect(googleCalls).toHaveLength(1);
    const { init } = googleCalls[0]!;
    expect(Object.keys(init.headers as Record<string, string>).sort()).toEqual(['content-type', 'x-goog-api-key']);
    const body = JSON.parse(String(init.body)) as {
      model: string;
      input: { type: string; text?: string }[];
      response_format?: unknown;
      generation_config?: unknown;
    };
    expect(body.model).toBe('gemini-nano-banana-3');
    expect(JSON.stringify(body)).toContain('with a lantern');
    expect(JSON.stringify(body)).toContain('1:1');
    expect(JSON.stringify(body)).toContain('"1K"');

    expect(error).toHaveAttribute('data-kind', 'quota');
    expect(screen.getByTestId('anchor-error-message')).toHaveTextContent(/no paid Nano Banana 3 access/i);
    expect(screen.getByTestId('anchor-error-meta')).toHaveTextContent('HTTP 429 · too_many_requests');
    expect(screen.getByTestId('anchor-error-upstream')).toHaveTextContent('limit: 0');
    expect(screen.getByTestId('anchor-error-kept')).toHaveTextContent('Your approved anchor was not changed.');
    expect(error).not.toHaveTextContent(SENTINEL);
    expect(screen.queryByTestId('anchor-generating')).toBeNull();
    expect(screen.getByTestId('anchor-generate')).toBeEnabled();
    expect(screen.getByTestId('anchor-preview')).toHaveAttribute('data-kind', 'approved');
    expect(sprite().anchor.approved).toEqual(kept);

    await act(() => new Promise((resolve) => setTimeout(resolve, 80)));
    expect(googleCalls).toHaveLength(1);

    await userEvent.click(screen.getByTestId('anchor-regenerate'));
    await waitFor(() => expect(googleCalls).toHaveLength(2));
    await waitFor(() => expect(screen.getByTestId('anchor-generation')).toHaveAttribute('data-status', 'failed'));
    await act(() => new Promise((resolve) => setTimeout(resolve, 80)));
    expect(googleCalls).toHaveLength(2);
    expect(sprite().anchor.generation).toMatchObject({ busy: false, attempts: 2 });
    expect(sprite().anchor.approved).toEqual(kept);

    expect(ledger).toHaveLength(2);
    expect(ledger.map((entry) => [entry.operation, entry.httpStatus, entry.code, entry.ok, entry.projectId])).toEqual([
      ['anchor', 429, 'too_many_requests', false, projectId],
      ['anchor', 429, 'too_many_requests', false, projectId],
    ]);
    expect(sprite().ledger.projectId).toBe(projectId);
    expect(JSON.stringify(studio().sprite)).not.toContain(SENTINEL);
  }, 40_000);

  it('shows the invalid-key reason with a key panel shortcut for an auth failure', async () => {
    stubFetch(() =>
      Promise.resolve(jsonResponse(400, [{ error: { code: 400, message: 'API key not valid. Please pass a valid API key.', status: 'INVALID_ARGUMENT' } }])),
    );
    localStorage.setItem('lumina.geminiKey', SENTINEL);
    render(<App />);
    await screen.findByTestId('page-sprites');
    await userEvent.click(screen.getByTestId('anchor-generate'));
    const error = await screen.findByTestId('anchor-error');
    expect(error).toHaveAttribute('data-kind', 'auth');
    expect(within(error).getByTestId('anchor-error-key')).toBeInTheDocument();
    expect(error).not.toHaveTextContent(SENTINEL);
  });

  it('shows a progress notice while Google answers and refuses a second press until it settles', async () => {
    let finish: (response: Response) => void = () => undefined;
    const { googleCalls } = stubFetch(() => new Promise<Response>((resolve) => (finish = resolve)));
    localStorage.setItem('lumina.geminiKey', SENTINEL);
    render(<App />);
    await screen.findByTestId('page-sprites');
    await userEvent.click(screen.getByTestId('anchor-generate'));
    await waitFor(() => expect(screen.getByTestId('anchor-generating')).toBeInTheDocument());
    expect(screen.getByTestId('anchor-generate')).toBeDisabled();
    expect(screen.getByTestId('anchor-sample')).toBeDisabled();
    expect(sprite().anchor.generation).toMatchObject({ busy: true, status: 'running' });

    finish(jsonResponse(429, OBJECT_SHAPED_429));
    await waitFor(() => expect(screen.getByTestId('anchor-generate')).toBeEnabled());
    expect(screen.queryByTestId('anchor-generating')).toBeNull();
    expect(googleCalls).toHaveLength(1);
  });
});

describe('a successful generation', () => {
  it('stages the image as a candidate with the prompt, leaves the approved anchor alone and replaces it only on approval', async () => {
    const { googleCalls } = stubFetch(() => Promise.resolve(jsonResponse(200, interaction(pngBase64()))));
    localStorage.setItem('lumina.geminiKey', SENTINEL);
    render(<App />);
    await screen.findByTestId('page-sprites');
    await approveSample();
    const sampleHash = sprite().anchor.approved!.hash;
    const projectId = sprite().projectId;

    await userEvent.click(screen.getByTestId('anchor-generate'));
    await waitFor(() => expect(screen.getByTestId('anchor-preview')).toHaveAttribute('data-kind', 'candidate'));
    expect(googleCalls).toHaveLength(1);
    expect(screen.queryByTestId('anchor-error')).toBeNull();
    expect(sprite().anchor.candidate).toMatchObject({ source: 'generated', width: 8, height: 8, stats: { opaque: 24 } });
    expect(sprite().anchor.candidate!.prompt).toContain('red panda');
    expect(sprite().anchor.approved!.hash).toBe(sampleHash);
    expect(screen.getByTestId('anchor-approved')).toHaveAttribute('data-hash', sampleHash);
    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toMatchObject({ operation: 'anchor', ok: true, projectId, httpStatus: 200 });

    await userEvent.click(screen.getByTestId('anchor-approve'));
    expect(sprite().anchor).toMatchObject({ approvedCount: 1, approvals: 2, approved: { source: 'generated' } });
    expect(sprite().anchor.approved!.hash).not.toBe(sampleHash);
  }, 30_000);

  it('reports an unreadable image as a failure and keeps the approved anchor', async () => {
    stubFetch(() => Promise.resolve(jsonResponse(200, interaction(Buffer.from('this is not a png').toString('base64')))));
    localStorage.setItem('lumina.geminiKey', SENTINEL);
    render(<App />);
    await screen.findByTestId('page-sprites');
    await approveSample();
    const kept = sprite().anchor.approved!;
    await userEvent.click(screen.getByTestId('anchor-generate'));
    const error = await screen.findByTestId('anchor-error');
    expect(error).toHaveAttribute('data-kind', 'no_image');
    expect(screen.getByTestId('anchor-error-message')).toHaveTextContent('could not read');
    expect(sprite().anchor.approved).toEqual(kept);
    expect(sprite().anchor.candidate).toBeNull();
    expect(screen.getByTestId('anchor-generate')).toBeEnabled();
  }, 30_000);
});
