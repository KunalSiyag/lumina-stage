import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  canvasHash,
  markReady,
  registerAutomation,
  registerReader,
  resetAutomation,
} from '../../../src/studio/automation';

type Studio = Record<string, unknown> & { read: Record<string, (...args: unknown[]) => Promise<unknown>> };
const studio = () => (window as unknown as { __studio: Studio }).__studio;

beforeEach(() => {
  resetAutomation();
  document.body.innerHTML = '';
});

afterEach(() => {
  resetAutomation();
});

describe('automation registry', () => {
  it('starts not ready and becomes ready only after markReady', () => {
    markReady();
    expect(studio().ready).toBe(true);
    resetAutomation();
    registerAutomation('route', () => ({ path: '/' }));
    expect(studio().ready).toBe(false);
  });

  it('returns a fresh JSON snapshot on every read', () => {
    const live = { count: 1, nested: { items: [1, 2] } };
    registerAutomation('demo', () => live);
    const first = studio().demo as typeof live;
    live.count = 2;
    live.nested.items.push(3);
    const second = studio().demo as typeof live;
    expect(first.count).toBe(1);
    expect(first.nested.items).toEqual([1, 2]);
    expect(second).toEqual({ count: 2, nested: { items: [1, 2, 3] } });
    expect(second).not.toBe(live);
  });

  it('cannot be written through: mutating a snapshot or assigning a field changes nothing', () => {
    const live = { value: 'kept' };
    registerAutomation('demo', () => live);
    (studio().demo as typeof live).value = 'changed';
    expect(live.value).toBe('kept');
    expect(() => {
      studio().demo = { value: 'replaced' };
    }).toThrow(TypeError);
    expect((studio().demo as typeof live).value).toBe('kept');
  });

  it('serialises undefined as null and keeps getters live', () => {
    const box: { value?: number } = {};
    registerAutomation('maybe', () => box.value);
    expect(studio().maybe).toBeNull();
    box.value = 4;
    expect(studio().maybe).toBe(4);
  });

  it('unregisters only its own getter', () => {
    const off = registerAutomation('demo', () => 1);
    registerAutomation('demo', () => 2);
    off();
    expect(studio().demo).toBe(2);
  });

  it('reserves ready and read', () => {
    expect(() => registerAutomation('ready', () => true)).toThrow(/reserved/);
    expect(() => registerAutomation('read', () => ({}))).toThrow(/reserved/);
  });

  it('lists the registered namespaces as enumerable fields', () => {
    registerAutomation('route', () => ({}));
    registerAutomation('key', () => ({}));
    expect(Object.keys(studio())).toEqual(expect.arrayContaining(['ready', 'route', 'key', 'read']));
  });

  it('exposes async readers under read.*', async () => {
    registerReader('answer', () => Promise.resolve(42));
    expect(await studio().read.answer?.()).toBe(42);
  });
});

describe('canvasHash', () => {
  it('hashes the PNG data URL of the canvas with the given test id', async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 7;
    canvas.height = 3;
    canvas.setAttribute('data-testid', 'hub-canvas');
    canvas.toDataURL = () => 'data:image/png;base64,AAAA';
    document.body.append(canvas);

    const expected = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('data:image/png;base64,AAAA'));
    const hex = [...new Uint8Array(expected)].map((b) => b.toString(16).padStart(2, '0')).join('');

    registerAutomation('route', () => ({}));
    expect(await studio().read.canvasHash?.('hub-canvas')).toEqual({ w: 7, h: 3, sha256: hex });
    expect(await canvasHash('hub-canvas')).toEqual({ w: 7, h: 3, sha256: hex });
  });

  it('rejects when no canvas has that test id', async () => {
    await expect(canvasHash('missing')).rejects.toThrow(/No canvas/);
  });
});
