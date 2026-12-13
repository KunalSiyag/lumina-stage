import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../../src/studio/App';
import { registerShellAutomation } from '../../../src/studio/shell';
import { keySnapshot } from '../../../src/studio/state/keyStore';
import { ARRAY_SHAPED_400, OBJECT_SHAPED_429, jsonResponse } from '../shared/gemini/helpers';
import { resetStudio } from './helpers';

const SENTINEL = 'contract-invalid-sentinel-key';

type Studio = Record<string, unknown>;
const studio = () => (window as unknown as { __studio: Studio }).__studio;

async function openPanel() {
  await userEvent.click(screen.getByTestId('key-button'));
  return screen.getByTestId('key-input') as HTMLInputElement;
}

beforeEach(() => {
  resetStudio();
  registerShellAutomation();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('key panel', () => {
  it('masks the input and stores the exact key in localStorage on save', async () => {
    render(<App />);
    const input = await openPanel();
    expect(input).toHaveAttribute('type', 'password');
    expect(input).toHaveAttribute('autocomplete', 'off');

    await userEvent.type(input, SENTINEL);
    await userEvent.click(screen.getByTestId('key-save'));

    expect(localStorage.getItem('lumina.geminiKey')).toBe(SENTINEL);
    expect(screen.getByTestId('key-status')).toHaveAttribute('data-present', 'true');
    expect(screen.getByTestId('key-button-state')).toHaveTextContent('saved');
    expect(studio().key).toEqual({ present: true, source: 'byok' });
  });

  it('never exposes the key through the automation surface or the DOM text', async () => {
    render(<App />);
    await userEvent.type(await openPanel(), SENTINEL);
    await userEvent.click(screen.getByTestId('key-save'));
    expect(JSON.stringify(Object.fromEntries(Object.keys(studio()).filter((k) => k !== 'read').map((k) => [k, studio()[k]])))).not.toContain(SENTINEL);
    expect(document.body.textContent).not.toContain(SENTINEL);
  });

  it('fills the masked input from storage when reopened and keeps it saved', async () => {
    localStorage.setItem('lumina.geminiKey', SENTINEL);
    render(<App />);
    expect((await openPanel()).value).toBe(SENTINEL);
  });

  it('clears storage, the input and the status, and a second open stays empty', async () => {
    localStorage.setItem('lumina.geminiKey', SENTINEL);
    render(<App />);
    const input = await openPanel();
    await userEvent.click(screen.getByTestId('key-clear'));

    expect(localStorage.getItem('lumina.geminiKey')).toBeNull();
    expect(input.value).toBe('');
    expect(screen.getByTestId('key-status')).toHaveAttribute('data-present', 'false');
    expect(studio().key).toEqual({ present: false, source: 'none' });

    await userEvent.click(screen.getByTestId('key-panel-close'));
    expect((await openPanel()).value).toBe('');
  });

  it('asks for a key instead of saving a blank value', async () => {
    render(<App />);
    await openPanel();
    await userEvent.click(screen.getByTestId('key-save'));
    expect(screen.getByTestId('key-notice')).toHaveTextContent('Paste a key first');
    expect(localStorage.getItem('lumina.geminiKey')).toBeNull();
  });

  it('reports where a call would get its key without holding the key in module state', () => {
    expect(keySnapshot()).toEqual({ present: false, source: 'none' });
    localStorage.setItem('lumina.geminiKey', 'written-by-someone-else');
    expect(keySnapshot()).toEqual({ present: true, source: 'byok' });
    localStorage.removeItem('lumina.geminiKey');
    expect(keySnapshot()).toEqual({ present: false, source: 'none' });
  });
});

describe('priced generation action', () => {
  it('shows the price, sends nothing until pressed, then posts only to Google with the two allowed headers', async () => {
    const fetchMock = vi.fn(() => Promise.resolve(jsonResponse(400, ARRAY_SHAPED_400)));
    vi.stubGlobal('fetch', fetchMock);
    render(<App />);
    await userEvent.type(await openPanel(), SENTINEL);
    await userEvent.click(screen.getByTestId('key-save'));

    expect(screen.getByTestId('gen-cost')).toHaveTextContent('$0.0336');
    expect(screen.getByTestId('gen-run')).toHaveTextContent('about $0.0336');
    expect(fetchMock).not.toHaveBeenCalled();

    await userEvent.click(screen.getByTestId('gen-run'));
    await waitFor(() => expect(screen.getByTestId('gen-error')).toBeInTheDocument());

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/interactions');
    expect(Object.keys(init.headers as Record<string, string>).sort()).toEqual(['content-type', 'x-goog-api-key']);
    expect((init.headers as Record<string, string>)['x-goog-api-key']).toBe(SENTINEL);
    expect(JSON.parse(String(init.body)).model).toBe('gemini-nano-banana-3');

    const error = screen.getByTestId('gen-error');
    expect(error).toHaveAttribute('data-kind', 'auth');
    expect(error).toHaveTextContent('API key not valid');
    expect(error).toHaveTextContent('HTTP 400');
    expect(error).not.toHaveTextContent(SENTINEL);
    expect(screen.getByTestId('gen-run')).toBeEnabled();
    expect(studio().gemini).toMatchObject({ inFlight: false, calls: expect.any(Number) });
  });

  it('shows the honest Free-Tier quota state and does not retry', async () => {
    const fetchMock = vi.fn(() => Promise.resolve(jsonResponse(429, OBJECT_SHAPED_429)));
    vi.stubGlobal('fetch', fetchMock);
    localStorage.setItem('lumina.geminiKey', SENTINEL);
    render(<App />);
    await openPanel();
    await userEvent.click(screen.getByTestId('gen-run'));
    await waitFor(() => expect(screen.getByTestId('gen-error')).toHaveAttribute('data-kind', 'quota'));
    expect(screen.getByTestId('gen-error')).toHaveTextContent('no paid Nano Banana 3 access');
    expect(screen.getByTestId('gen-run')).toBeEnabled();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('disables the button while a call is in flight and settles afterwards', async () => {
    let finish: (response: Response) => void = () => undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise<Response>((resolve) => (finish = resolve))),
    );
    localStorage.setItem('lumina.geminiKey', SENTINEL);
    render(<App />);
    await openPanel();
    await userEvent.click(screen.getByTestId('gen-run'));
    await waitFor(() => expect(screen.getByTestId('gen-run')).toBeDisabled());
    expect(screen.getByTestId('gen-status')).toHaveAttribute('data-status', 'running');
    expect(studio().gemini).toMatchObject({ inFlight: true });

    finish(jsonResponse(400, ARRAY_SHAPED_400));
    await waitFor(() => expect(screen.getByTestId('gen-run')).toBeEnabled());
    expect(screen.getByTestId('gen-status')).toHaveAttribute('data-status', 'error');
  });

  it('without a key makes no request and points to the sample library; clearing never reuses the old key', async () => {
    const fetchMock = vi.fn(() => Promise.resolve(jsonResponse(400, ARRAY_SHAPED_400)));
    vi.stubGlobal('fetch', fetchMock);
    render(<App />);
    await userEvent.type(await openPanel(), SENTINEL);
    await userEvent.click(screen.getByTestId('key-save'));
    await userEvent.click(screen.getByTestId('gen-run'));
    await waitFor(() => expect(screen.getByTestId('gen-error')).toHaveAttribute('data-kind', 'auth'));
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await userEvent.click(screen.getByTestId('key-clear'));
    expect(screen.queryByTestId('gen-error')).not.toBeInTheDocument();

    await userEvent.click(screen.getByTestId('gen-run'));
    await waitFor(() => expect(screen.getByTestId('gen-error')).toHaveAttribute('data-kind', 'missing_key'));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('gen-error-samples')).toHaveAttribute('href', '#/samples');
  });

  it('shows a generated image only when the response really carries one', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(
          jsonResponse(200, {
            id: 'v1_ok',
            status: 'completed',
            steps: [{ type: 'model_output', content: [{ type: 'image', data: 'aW1hZ2U=', mime_type: 'image/png' }] }],
          }),
        ),
      ),
    );
    localStorage.setItem('lumina.geminiKey', SENTINEL);
    render(<App />);
    await openPanel();
    await userEvent.click(screen.getByTestId('gen-run'));
    const image = await screen.findByTestId('gen-result-image');
    expect(image).toHaveAttribute('src', 'data:image/png;base64,aW1hZ2U=');
    expect(screen.getByTestId('gen-status')).toHaveAttribute('data-status', 'done');
  });
});
