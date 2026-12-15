import 'fake-indexeddb/auto';
import fs from 'node:fs';
import path from 'node:path';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { PNG } from 'pngjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLedgerHook, type LedgerEntry } from '../../../../src/shared/gemini';
import { drawLayoutGuide } from '../../../../src/shared/pipeline/guide';
import { App } from '../../../../src/studio/App';
import { registerShellAutomation } from '../../../../src/studio/shell';
import { useSprite } from '../../../../src/studio/sprite/spriteStore';
import { blank, fillRect, pngBytes, readPng } from '../../../fixtures/synthetic';
import { OBJECT_SHAPED_429, jsonResponse } from '../../shared/gemini/helpers';
import { resetStudio } from '../helpers';
import { SENTINEL, interaction, sha256, stubCanvas, stubFetch } from './wizardHelpers';

vi.mock('../../../../src/shared/pipeline/workers', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../../../src/shared/pipeline/workers')>();
  const { inProcessPipelineClient: client } = await import('../../../fixtures/pipeline-worker');
  return { ...original, createPipelineClient: () => client() };
});

const UPLOADS = path.resolve(__dirname, '../../../fixtures/upload');
const DEMO = path.resolve(__dirname, '../../../../public/demo');

type Studio = Record<string, unknown>;
type SpriteView = ReturnType<typeof import('../../../../src/studio/sprite/snapshots').spriteSnapshot>;
const studio = () => (window as unknown as { __studio: Studio }).__studio;
const sprite = () => studio().sprite as SpriteView;

let ledger: LedgerEntry[];

function uploadFile(name: string): File {
  return new File([new Uint8Array(fs.readFileSync(path.join(UPLOADS, name)))], name, { type: 'image/png' });
}

async function approveSampleAnchor() {
  await userEvent.click(screen.getByTestId('anchor-sample'));
  await waitFor(() => expect(screen.getByTestId('anchor-preview')).toHaveAttribute('data-kind', 'candidate'), { timeout: 20_000 });
  await userEvent.click(screen.getByTestId('anchor-approve'));
  expect(screen.getByTestId('anchor-preview')).toHaveAttribute('data-kind', 'approved');
}

async function openStrips() {
  await userEvent.click(within(screen.getByTestId('wizard-step-strips')).getByRole('button'));
  await screen.findByTestId('step-strips');
}

async function approveAndOpen() {
  await approveSampleAnchor();
  await openStrips();
}

async function sliced() {
  await waitFor(() => expect(screen.getByTestId('strip-slice')).toHaveAttribute('data-state', 'ready'), { timeout: 25_000 });
}

function stripPng(figures: number, width = 64, height = 16): string {
  const image = blank(width, height);
  const step = width / figures;
  for (let i = 0; i < figures; i += 1) fillRect(image, Math.round(i * step + step * 0.25), 2, Math.round(step * 0.5), 12, [30 + i * 20, 120, 200, 255]);
  return Buffer.from(pngBytes(image)).toString('base64');
}

interface SentBody {
  model: string;
  store: boolean;
  input: ({ type: 'text'; text: string } | { type: 'image'; mime_type: string; data: string })[];
  response_format: { type: string; background?: string; mime_type: string; aspect_ratio?: string; image_size: string };
  generation_config: { thinking_level: string };
}

function sentBody(init: RequestInit): SentBody {
  return JSON.parse(String(init.body)) as SentBody;
}

function decodedImages(body: SentBody): PNG[] {
  return body.input.flatMap((item) => (item.type === 'image' ? [PNG.sync.read(Buffer.from(item.data, 'base64'))] : []));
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

describe('strips step gate', () => {
  it('needs the approved anchor first and offers the way back', async () => {
    stubFetch();
    render(<App />);
    await screen.findByTestId('page-sprites');
    await openStrips();
    expect(screen.getByTestId('step-strips')).toHaveAttribute('data-state', 'needs-anchor');
    expect(screen.getByTestId('strips-need-anchor')).toHaveTextContent('Approve an anchor first');
    expect(screen.queryByTestId('strip-generate')).toBeNull();
    expect(sprite()).toMatchObject({ step: 'strips', strip: { activeId: null, sources: [] } });

    await userEvent.click(screen.getByTestId('strips-back-to-anchor'));
    expect(screen.getByTestId('anchor-preview')).toBeInTheDocument();
    expect(sprite().step).toBe('anchor');
  });

  it('opens with an empty strip view and the three sources once an anchor is approved', async () => {
    const { googleCalls } = stubFetch();
    render(<App />);
    await screen.findByTestId('page-sprites');
    await approveAndOpen();
    expect(screen.getByTestId('wizard-step-strips')).toHaveAttribute('data-state', 'current');
    expect(screen.getByTestId('strip-preview')).toHaveAttribute('data-kind', 'empty');
    expect(screen.getByTestId('strip-source-sample')).toBeInTheDocument();
    expect(screen.getByTestId('strip-source-upload')).toBeInTheDocument();
    expect(screen.getByTestId('strip-source-generate')).toBeInTheDocument();
    expect(googleCalls).toEqual([]);
  }, 30_000);
});

describe('sample strips', () => {
  it('make the bundled strip active at native size, cut it into four cells and never call Google', async () => {
    const { googleCalls, urls } = stubFetch();
    render(<App />);
    await screen.findByTestId('page-sprites');
    await approveAndOpen();
    await userEvent.click(await screen.findByTestId('strip-sample-fox-strip-idle'));
    await sliced();

    const file = readPng(path.join(DEMO, 'fox-strip-idle.png'));
    const view = sprite();
    expect(view.strip.activeId).toBe(view.strip.sources[0]!.assetId);
    expect(view.strip.sources).toHaveLength(1);
    expect(view.strip.sources[0]).toMatchObject({
      sampleId: 'fox-strip-idle',
      origin: 'sample',
      width: 2048,
      height: 683,
      hash: sha256(file),
      requestedCount: 4,
    });
    expect(screen.getByTestId('strip-preview')).toHaveAttribute('data-kind', 'active');
    expect(screen.getByTestId('strip-preview')).toHaveAttribute('data-hash', sha256(file));
    expect(screen.getByTestId('strip-meta-size')).toHaveTextContent('2048 × 683');
    expect(screen.getByTestId('strip-requested')).toHaveValue(4);

    expect(view.slices.active).toMatchObject({ state: 'ready', status: 'match', requested: 4, found: 4, frameCount: 4, message: 'found 4' });
    expect(view.slices.active!.boxes).toHaveLength(4);
    expect(view.slices.active!.frameHashes).toHaveLength(4);
    expect(screen.getByTestId('strip-slice-chip')).toHaveTextContent('Count matches');
    expect(screen.getByTestId('strip-cells')).toHaveAttribute('data-count', '4');
    expect(screen.queryByTestId('strip-mismatch')).toBeNull();
    expect(screen.getAllByTestId(/^strip-box-\d+$/)).toHaveLength(4);

    expect(googleCalls).toEqual([]);
    expect(urls).toContain('demo/fox-strip-idle.png');
    expect(urls.some((url) => url.includes('googleapis'))).toBe(false);
    expect(ledger).toEqual([]);
  }, 40_000);

  it('shows an already held sample again instead of adding it twice', async () => {
    stubFetch();
    render(<App />);
    await screen.findByTestId('page-sprites');
    await approveAndOpen();
    await userEvent.click(await screen.findByTestId('strip-sample-fox-strip-idle'));
    await sliced();
    expect(screen.getByTestId('strip-sample-fox-strip-idle')).toHaveTextContent('Show the idle strip');

    await userEvent.click(await screen.findByTestId('strip-sample-fox-strip-walk'));
    await waitFor(() => expect(sprite().strip.sources).toHaveLength(2));
    await sliced();
    expect(screen.getByTestId('strip-list')).toBeInTheDocument();
    const [idle] = sprite().strip.sources;

    await userEvent.click(screen.getByTestId('strip-sample-fox-strip-idle'));
    expect(sprite().strip.sources).toHaveLength(2);
    expect(sprite().strip.activeId).toBe(idle!.assetId);
    expect(screen.getByTestId('strip-notice')).toHaveTextContent('already in this project');
  }, 60_000);
});

describe('uploaded strips', () => {
  it('keep their native pixels and uneven positions: four boxes, each around its own figure, no uniform grid', async () => {
    const { googleCalls } = stubFetch();
    render(<App />);
    await screen.findByTestId('page-sprites');
    await approveAndOpen();
    await userEvent.upload(screen.getByTestId('strip-upload'), uploadFile('strip-uneven-4.png'));
    await sliced();

    const expected = readPng(path.join(UPLOADS, 'strip-uneven-4.png'));
    const source = sprite().strip.sources[0]!;
    expect(source).toMatchObject({ origin: 'upload', fileName: 'strip-uneven-4.png', width: 1024, height: 256, hash: sha256(expected), requestedCount: 4 });
    expect(screen.getByTestId('strip-preview')).toHaveAttribute('data-hash', sha256(expected));
    expect(screen.getByTestId('strip-requested')).toBeInTheDocument();

    const slice = sprite().slices.active!;
    expect(slice).toMatchObject({ status: 'match', requested: 4, found: 4 });
    const centers = [118, 352, 604, 902];
    slice.boxes.forEach((box, index) => {
      expect(box.x).toBeLessThanOrEqual(centers[index]!);
      expect(box.x + box.w).toBeGreaterThanOrEqual(centers[index]!);
    });
    const gaps = slice.boxes.slice(1).map((box, index) => box.x - slice.boxes[index]!.x);
    expect(new Set(gaps).size).toBeGreaterThan(1);
    expect(slice.specksDropped).toBeGreaterThan(0);
    expect(googleCalls).toEqual([]);
  }, 40_000);

  it('report a count mismatch outright when touching figures cannot be separated, and never pad or trim', async () => {
    stubFetch();
    render(<App />);
    await screen.findByTestId('page-sprites');
    await approveAndOpen();
    await userEvent.upload(screen.getByTestId('strip-upload'), uploadFile('strip-touching.png'));
    await sliced();

    expect(screen.getByTestId('strip-slice')).toHaveAttribute('data-status', 'mismatch');
    expect(screen.getByTestId('strip-slice-message')).toHaveTextContent('requested 4, found 3');
    expect(screen.getByTestId('strip-slice-chip')).toHaveTextContent('Count mismatch');
    expect(screen.getByTestId('strip-mismatch')).toHaveTextContent('found 3 figures, but 4 were expected');
    expect(screen.getByTestId('strip-cells')).toHaveAttribute('data-count', '3');
    expect(sprite().slices.active).toMatchObject({ status: 'mismatch', requested: 4, found: 3, message: 'requested 4, found 3', frameCount: 3 });
    expect(sprite().slices.active!.boxes).toHaveLength(3);

    fireEvent.change(screen.getByTestId('strip-requested'), { target: { value: '3' } });
    expect(screen.getByTestId('strip-slice-message')).toHaveTextContent('found 3');
    expect(screen.getByTestId('strip-slice')).toHaveAttribute('data-status', 'match');
    expect(screen.queryByTestId('strip-mismatch')).toBeNull();
    expect(sprite().strip.sources[0]!.requestedCount).toBe(3);
  }, 40_000);

  it('judge the same boxes against a new requested count and ignore counts outside 1 to 16', async () => {
    stubFetch();
    render(<App />);
    await screen.findByTestId('page-sprites');
    await approveAndOpen();
    await userEvent.upload(screen.getByTestId('strip-upload'), uploadFile('strip-uneven-4.png'));
    await sliced();
    const boxes = sprite().slices.active!.boxes;
    const hashes = sprite().slices.active!.frameHashes;

    fireEvent.change(screen.getByTestId('strip-requested'), { target: { value: '6' } });
    expect(screen.getByTestId('strip-slice-message')).toHaveTextContent('requested 6, found 4');
    expect(sprite().slices.active).toMatchObject({ status: 'mismatch', requested: 6, found: 4, message: 'requested 6, found 4' });
    expect(sprite().slices.active!.boxes).toEqual(boxes);
    expect(sprite().slices.active!.frameHashes).toEqual(hashes);

    fireEvent.change(screen.getByTestId('strip-requested'), { target: { value: '0' } });
    fireEvent.change(screen.getByTestId('strip-requested'), { target: { value: '17' } });
    expect(sprite().strip.sources[0]!.requestedCount).toBe(6);
  }, 40_000);

  it('refuse a file that is not an image, say why, and leave the project as it was', async () => {
    stubFetch();
    render(<App />);
    await screen.findByTestId('page-sprites');
    await approveAndOpen();
    await userEvent.upload(screen.getByTestId('strip-upload'), uploadFile('strip-uneven-4.png'));
    await sliced();
    const before = sprite().strip;

    const user = userEvent.setup({ applyAccept: false });
    await user.upload(screen.getByTestId('strip-upload'), new File(['not a picture'], 'notes.txt', { type: 'text/plain' }));
    expect(await screen.findByTestId('strip-import-error')).toHaveTextContent('notes.txt could not be read as an image');
    expect(sprite().strip.sources).toEqual(before.sources);
    expect(sprite().strip.activeId).toBe(before.activeId);
    expect(sprite().anchor.approved).not.toBeNull();
    await userEvent.click(screen.getByTestId('strip-import-error-dismiss'));
    expect(screen.queryByTestId('strip-import-error')).toBeNull();
  }, 40_000);

  it('warn without blocking when the image has no transparency, and name an empty image', async () => {
    stubFetch();
    const flat = blank(32, 8);
    fillRect(flat, 0, 0, 32, 8, [10, 200, 30, 255]);
    render(<App />);
    await screen.findByTestId('page-sprites');
    await approveAndOpen();
    await userEvent.upload(screen.getByTestId('strip-upload'), new File([new Uint8Array(pngBytes(flat))], 'flat.png', { type: 'image/png' }));
    await sliced();
    expect(screen.getByTestId('strip-warning')).toHaveTextContent('no transparent pixels');

    await userEvent.upload(screen.getByTestId('strip-upload'), new File([new Uint8Array(pngBytes(blank(32, 8)))], 'empty.png', { type: 'image/png' }));
    await waitFor(() => expect(sprite().strip.sources).toHaveLength(2));
    await waitFor(() => expect(screen.getByTestId('strip-empty')).toHaveTextContent('Nothing in this image is visible'));
    expect(sprite().slices.active).toMatchObject({ status: 'empty', found: 0 });
  }, 40_000);
});

describe('strip requests', () => {
  it.each([
    [4, '4:1', 512],
    [8, '8:1', 256],
  ])('a %i-frame request is 2K, %s, transparent PNG, and carries the approved anchor plus a matching layout guide', async (frames, ratio, guideHeight) => {
    const { googleCalls } = stubFetch(() => Promise.resolve(jsonResponse(429, OBJECT_SHAPED_429)));
    localStorage.setItem('lumina.geminiKey', SENTINEL);
    render(<App />);
    await screen.findByTestId('page-sprites');
    await approveAndOpen();
    const anchor = useSprite.getState().anchor!;
    await userEvent.selectOptions(screen.getByTestId('strip-frames'), String(frames));
    expect(screen.getByTestId('strip-request')).toHaveAttribute('data-size', '2K');
    expect(screen.getByTestId('strip-request')).toHaveAttribute('data-aspect', ratio);
    expect(screen.getByTestId('strip-request')).toHaveAttribute('data-references', '2');
    await waitFor(() => expect(screen.getByTestId('strip-guide')).toHaveAttribute('data-frames', String(frames)));
    expect(screen.getByTestId('strip-guide')).toHaveAttribute('data-aspect', ratio);

    await userEvent.click(screen.getByTestId('strip-generate'));
    await screen.findByTestId('strip-error');
    expect(googleCalls).toHaveLength(1);
    const { init } = googleCalls[0]!;
    expect(Object.keys(init.headers as Record<string, string>).sort()).toEqual(['content-type', 'x-goog-api-key']);

    const body = sentBody(init);
    expect(body.model).toBe('gemini-nano-banana-3');
    expect(body.response_format).toEqual({ type: 'image', background: 'transparent', mime_type: 'image/png', aspect_ratio: ratio, image_size: '2K' });
    expect(body.input.map((item) => item.type)).toEqual(['text', 'image', 'image']);
    expect(body.input.filter((item) => item.type === 'image').every((item) => item.mime_type === 'image/png')).toBe(true);
    expect(JSON.stringify(body)).toContain(`exactly ${frames} animation frames`);

    const [sentAnchor, sentGuide] = decodedImages(body);
    expect([sentAnchor!.width, sentAnchor!.height]).toEqual([anchor.image.width, anchor.image.height]);
    expect(Buffer.from(sentAnchor!.data).equals(Buffer.from(anchor.image.data))).toBe(true);

    const guide = drawLayoutGuide(frames);
    expect([sentGuide!.width, sentGuide!.height]).toEqual([2048, guideHeight]);
    expect(Buffer.from(sentGuide!.data).equals(Buffer.from(guide.image.data))).toBe(true);
    expect(Buffer.from(sentGuide!.data).equals(Buffer.from(sentAnchor!.data))).toBe(false);
    expect(guide.cells).toHaveLength(frames);

    expect(sprite().strip.request).toMatchObject({
      frameCount: frames,
      imageSize: '2K',
      aspectRatio: ratio,
      background: 'transparent',
      mimeType: 'image/png',
      referenceCount: 2,
      anchorHash: anchor.hash,
    });
    expect(sprite().strip.request!.guide.cells).toHaveLength(frames);
  }, 40_000);

  it('does not mention an API revision header or any extra header', async () => {
    const { googleCalls } = stubFetch(() => Promise.resolve(jsonResponse(429, OBJECT_SHAPED_429)));
    localStorage.setItem('lumina.geminiKey', SENTINEL);
    render(<App />);
    await screen.findByTestId('page-sprites');
    await approveAndOpen();
    await userEvent.click(screen.getByTestId('strip-generate'));
    await screen.findByTestId('strip-error');
    const headers = Object.keys(googleCalls[0]!.init.headers as Record<string, string>).map((name) => name.toLowerCase());
    expect(headers).not.toContain('api-revision');
    expect(headers).toEqual(['content-type', 'x-goog-api-key']);
  }, 40_000);
});

describe('strip generation with a zero-quota key', () => {
  it('posts once per press, shows the quota text honestly, never retries and keeps the anchor and strips', async () => {
    const { googleCalls } = stubFetch(() => Promise.resolve(jsonResponse(429, OBJECT_SHAPED_429)));
    localStorage.setItem('lumina.geminiKey', SENTINEL);
    render(<App />);
    await screen.findByTestId('page-sprites');
    await approveAndOpen();
    await userEvent.click(await screen.findByTestId('strip-sample-fox-strip-idle'));
    await sliced();
    const anchor = sprite().anchor.approved!;
    const strips = sprite().strip.sources;
    const projectId = sprite().projectId;

    await userEvent.click(screen.getByTestId('strip-generate'));
    const error = await screen.findByTestId('strip-error');
    expect(googleCalls).toHaveLength(1);
    expect(error).toHaveAttribute('data-kind', 'quota');
    expect(screen.getByTestId('strip-error-message')).toHaveTextContent(/no paid Nano Banana 3 access/i);
    expect(screen.getByTestId('strip-error-meta')).toHaveTextContent('HTTP 429 · too_many_requests');
    expect(screen.getByTestId('strip-error-upstream')).toHaveTextContent('limit: 0');
    expect(screen.getByTestId('strip-error-kept')).toHaveTextContent('Your approved anchor and the strips already in the project were not changed.');
    expect(error).not.toHaveTextContent(SENTINEL);
    expect(screen.queryByTestId('strip-generating')).toBeNull();
    expect(screen.getByTestId('strip-generate')).toBeEnabled();
    expect(sprite().anchor.approved).toEqual(anchor);
    expect(sprite().strip.sources).toEqual(strips);
    expect(sprite().strip.generation).toMatchObject({ busy: false, status: 'failed', attempts: 1, failure: { kind: 'quota', status: 429 } });

    await act(() => new Promise((resolve) => setTimeout(resolve, 80)));
    expect(googleCalls).toHaveLength(1);

    expect(ledger.map((entry) => [entry.operation, entry.httpStatus, entry.code, entry.ok, entry.projectId])).toEqual([['strip', 429, 'too_many_requests', false, projectId]]);
    expect(sprite().ledger.attempts).toMatchObject([{ operation: 'strip', outcome: 'quota', status: 429, reachedNetwork: true }]);
    expect(JSON.stringify(studio().sprite)).not.toContain(SENTINEL);
  }, 60_000);

  it('answers a 4-frame and then an 8-frame press with one request each', async () => {
    const { googleCalls } = stubFetch(() => Promise.resolve(jsonResponse(429, OBJECT_SHAPED_429)));
    localStorage.setItem('lumina.geminiKey', SENTINEL);
    render(<App />);
    await screen.findByTestId('page-sprites');
    await approveAndOpen();

    await userEvent.click(screen.getByTestId('strip-generate'));
    await screen.findByTestId('strip-error');
    await userEvent.selectOptions(screen.getByTestId('strip-frames'), '8');
    await userEvent.click(screen.getByTestId('strip-generate'));
    await waitFor(() => expect(googleCalls).toHaveLength(2));
    await waitFor(() => expect(screen.getByTestId('strip-generation')).toHaveAttribute('data-status', 'failed'));
    await act(() => new Promise((resolve) => setTimeout(resolve, 80)));

    expect(googleCalls).toHaveLength(2);
    expect(googleCalls.map(({ init }) => sentBody(init).response_format.aspect_ratio)).toEqual(['4:1', '8:1']);
    expect(googleCalls.map(({ init }) => sentBody(init).response_format.image_size)).toEqual(['2K', '2K']);
    expect(ledger.map((entry) => entry.operation)).toEqual(['strip', 'strip']);
    expect(sprite().strip.sources).toEqual([]);
    expect(sprite().strip.generation.attempts).toBe(2);
  }, 60_000);

  it('shows progress while Google answers and refuses a second press until it settles', async () => {
    let finish: (response: Response) => void = () => undefined;
    const { googleCalls } = stubFetch(() => new Promise<Response>((resolve) => (finish = resolve)));
    localStorage.setItem('lumina.geminiKey', SENTINEL);
    render(<App />);
    await screen.findByTestId('page-sprites');
    await approveAndOpen();
    await userEvent.click(screen.getByTestId('strip-generate'));
    await waitFor(() => expect(screen.getByTestId('strip-generating')).toBeInTheDocument());
    expect(screen.getByTestId('strip-generate')).toBeDisabled();
    expect(screen.getByTestId('strip-sample-fox-strip-idle')).toBeDisabled();
    expect(screen.getByTestId('sprite-reset')).toBeDisabled();
    expect(sprite().strip.generation).toMatchObject({ busy: true, status: 'running' });

    finish(jsonResponse(429, OBJECT_SHAPED_429));
    await waitFor(() => expect(screen.getByTestId('strip-generate')).toBeEnabled());
    expect(googleCalls).toHaveLength(1);
  }, 40_000);
});

describe('strip generation without a key', () => {
  it('answers at once, sends nothing and leaves the sample strip path open', async () => {
    const { googleCalls } = stubFetch();
    render(<App />);
    await screen.findByTestId('page-sprites');
    await approveAndOpen();
    await userEvent.click(screen.getByTestId('strip-generate'));

    const error = await screen.findByTestId('strip-error');
    expect(error).toHaveAttribute('data-kind', 'missing_key');
    expect(screen.getByTestId('strip-error-message')).toHaveTextContent('none is saved in this browser. Nothing was sent to Google.');
    expect(screen.queryByTestId('strip-generating')).toBeNull();
    expect(googleCalls).toEqual([]);
    expect(ledger).toEqual([]);
    expect(sprite().strip.generation).toMatchObject({ busy: false, status: 'failed', attempts: 1, failure: { kind: 'missing_key' } });

    await userEvent.click(within(error).getByTestId('strip-error-sample'));
    await sliced();
    expect(screen.queryByTestId('strip-error')).toBeNull();
    expect(sprite().strip.sources).toHaveLength(1);
    expect(googleCalls).toEqual([]);
  }, 40_000);

  it('does not send an empty prompt', async () => {
    const { googleCalls } = stubFetch();
    localStorage.setItem('lumina.geminiKey', SENTINEL);
    render(<App />);
    await screen.findByTestId('page-sprites');
    await approveAndOpen();
    await userEvent.clear(screen.getByTestId('strip-prompt'));
    await userEvent.click(screen.getByTestId('strip-generate'));
    expect(screen.getByTestId('strip-prompt-notice')).toHaveTextContent('Describe the animation first. Nothing was sent.');
    expect(googleCalls).toEqual([]);
    expect(sprite().strip.generation.attempts).toBe(0);
  }, 40_000);
});

describe('a successful strip generation', () => {
  it('adds the returned image as a strip at its native size, slices it and leaves the anchor alone', async () => {
    const data = stripPng(4);
    const { googleCalls } = stubFetch(() => Promise.resolve(jsonResponse(200, interaction(data))));
    localStorage.setItem('lumina.geminiKey', SENTINEL);
    render(<App />);
    await screen.findByTestId('page-sprites');
    await approveAndOpen();
    const anchor = sprite().anchor.approved!;
    const projectId = sprite().projectId;

    await userEvent.click(screen.getByTestId('strip-generate'));
    await waitFor(() => expect(screen.getByTestId('strip-preview')).toHaveAttribute('data-kind', 'active'));
    await sliced();
    expect(googleCalls).toHaveLength(1);

    const returned = PNG.sync.read(Buffer.from(data, 'base64'));
    const source = sprite().strip.sources[0]!;
    expect(source).toMatchObject({ origin: 'generated', width: 64, height: 16, requestedCount: 4 });
    expect(source.prompt).toContain('walk cycle');
    expect(source.hash).toBe(sha256({ data: new Uint8ClampedArray(returned.data) }));
    expect(screen.getByTestId('strip-origin')).toHaveTextContent('Generated by Nano Banana 3');
    expect(sprite().slices.active).toMatchObject({ status: 'match', found: 4, requested: 4 });
    expect(sprite().anchor.approved).toEqual(anchor);
    expect(sprite().strip.generation).toMatchObject({ status: 'succeeded', attempts: 1, failure: null });
    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toMatchObject({ operation: 'strip', ok: true, projectId, httpStatus: 200 });
  }, 40_000);

  it('reports an unreadable image as a failure and keeps every strip', async () => {
    stubFetch(() => Promise.resolve(jsonResponse(200, interaction(Buffer.from('this is not a png').toString('base64')))));
    localStorage.setItem('lumina.geminiKey', SENTINEL);
    render(<App />);
    await screen.findByTestId('page-sprites');
    await approveAndOpen();
    await userEvent.click(await screen.findByTestId('strip-sample-fox-strip-idle'));
    await sliced();
    const strips = sprite().strip.sources;

    await userEvent.click(screen.getByTestId('strip-generate'));
    const error = await screen.findByTestId('strip-error');
    expect(error).toHaveAttribute('data-kind', 'no_image');
    expect(sprite().strip.sources).toEqual(strips);
    expect(screen.getByTestId('strip-generate')).toBeEnabled();
  }, 40_000);
});

describe('starting over', () => {
  it('forgets the strips, their slices and the strip attempts', async () => {
    stubFetch();
    render(<App />);
    await screen.findByTestId('page-sprites');
    await approveAndOpen();
    await userEvent.click(screen.getByTestId('strip-generate'));
    await screen.findByTestId('strip-error');
    await userEvent.click(await screen.findByTestId('strip-sample-fox-strip-idle'));
    await sliced();
    const before = sprite().projectId;

    await userEvent.click(screen.getByTestId('sprite-reset'));
    expect(sprite().projectId).not.toBe(before);
    expect(sprite().strip).toMatchObject({ activeId: null, sources: [], generation: { status: 'idle', attempts: 0, failure: null } });
    expect(sprite().slices).toMatchObject({ activeId: null, active: null, items: [] });
    expect(sprite().ledger.attempts).toEqual([]);
  }, 60_000);
});

describe('letterboxed square and tall strip overlays', () => {
  it('uses xMidYMid meet on strip-boxes for square and tall uploads so guides match object-fit: contain pixels', async () => {
    stubFetch();
    render(<App />);
    await screen.findByTestId('page-sprites');
    await approveAndOpen();

    // Build a 256x512 tall strip with 2 vertical figures
    const tall = blank(256, 512);
    fillRect(tall, 32, 32, 192, 180, [220, 60, 60, 255]);
    fillRect(tall, 32, 280, 192, 180, [60, 180, 90, 255]);
    const tallFile = new File([new Uint8Array(pngBytes(tall))], 'tall-256x512.png', { type: 'image/png' });

    await userEvent.upload(screen.getByTestId('strip-upload'), tallFile);
    await sliced();

    const svg = screen.getByTestId('strip-boxes');
    expect(svg).toHaveAttribute('viewBox', '0 0 256 512');
    expect(svg).toHaveAttribute('preserveAspectRatio', 'xMidYMid meet');
  }, 40_000);
});
