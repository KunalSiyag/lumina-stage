import crypto from 'node:crypto';
import { unzipSync } from 'fflate';
import { PNG } from 'pngjs';
import { describe, expect, it, vi } from 'vitest';
import { zipClipFrames, zipEntries } from '../../../../src/shared/export/zip';
import { standardClips } from '../../../fixtures/sprite-fixture';
import { pngBytes } from '../../../fixtures/synthetic';
import { writeEvidence } from '../../../fixtures/evidence';

const sha = (bytes: Uint8Array): string => crypto.createHash('sha256').update(bytes).digest('hex');

interface CentralEntry {
  name: string;
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  flags: number;
}

/** Reads the central directory by hand, so the entry list does not depend on any zip library. */
function centralDirectory(zip: Uint8Array): CentralEntry[] {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  let end = zip.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end -= 1;
  if (end < 0) throw new Error('No end-of-central-directory record.');
  const count = view.getUint16(end + 10, true);
  let p = view.getUint32(end + 16, true);
  const entries: CentralEntry[] = [];
  for (let i = 0; i < count; i += 1) {
    if (view.getUint32(p, true) !== 0x02014b50) throw new Error('Bad central directory record.');
    const nameLength = view.getUint16(p + 28, true);
    const extraLength = view.getUint16(p + 30, true);
    const commentLength = view.getUint16(p + 32, true);
    entries.push({
      flags: view.getUint16(p + 8, true),
      method: view.getUint16(p + 10, true),
      compressedSize: view.getUint32(p + 20, true),
      uncompressedSize: view.getUint32(p + 24, true),
      name: new TextDecoder().decode(zip.subarray(p + 46, p + 46 + nameLength)),
    });
    p += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

describe('frame ZIP (VAL-EXPORT-004)', () => {
  const clips = standardClips();
  const names = ['idle_0', 'idle_1', 'idle_2', 'idle_3', 'run_0', 'run_1', 'run_2', 'run_3', 'run_4', 'run_5'].map((n) => n + '.png');
  const frames = clips.flatMap((clip) => clip.frames);
  // Pre-encoded by pngjs, a different encoder from the one the exporter uses for its own frames.
  const inputs = frames.map((frame, i) => ({ name: names[i]!, data: pngBytes(frame) }));

  it('holds exactly the ten PNG entries, no directories, and every entry is byte-identical to its input', () => {
    const zip = zipEntries(inputs);
    const file = writeEvidence('hero-frames.zip', zip);
    expect(Array.from(zip.subarray(0, 4))).toEqual([0x50, 0x4b, 0x03, 0x04]);

    const entries = unzipSync(zip);
    const sorted = Object.keys(entries).sort();
    console.log('zip file', file, 'entries', sorted.join(','));
    expect(sorted).toEqual([...names].sort());
    expect(sorted.some((name) => name.endsWith('/'))).toBe(false);
    const hashes = inputs.map((input) => [sha(entries[input.name]!), sha(input.data)]);
    for (const [got, want] of hashes) expect(got).toBe(want);
    expect(inputs.every((input) => Buffer.from(entries[input.name]!).equals(Buffer.from(input.data)))).toBe(true);
  });

  it('reads back through pngjs as 64x64 with the source RGBA content', () => {
    const entries = unzipSync(zipEntries(inputs));
    names.forEach((name, i) => {
      const decoded = PNG.sync.read(Buffer.from(entries[name]!));
      expect([decoded.width, decoded.height]).toEqual([64, 64]);
      expect(Buffer.from(decoded.data).equals(Buffer.from(frames[i]!.data))).toBe(true);
    });
  });

  it('lists ten file records, in input order, with no directory records and no encryption', () => {
    const records = centralDirectory(zipEntries(inputs));
    expect(records.map((r) => r.name)).toEqual(names);
    for (const record of records) {
        expect(record.name.endsWith('/')).toBe(false);
        expect(record.flags & 1).toBe(0);
        expect(record.uncompressedSize).toBe(inputs.find((i) => i.name === record.name)!.data.length);
    }
  });

  it('stores the PNG data without deflating it a second time', () => {
    for (const record of centralDirectory(zipEntries(inputs))) expect(record.method).toBe(0);
  });

  it('zipClipFrames writes <clip>_<n>.png entries whose pixels equal the frames', () => {
    const zip = zipClipFrames(clips);
    const entries = unzipSync(zip);
    expect(Object.keys(entries).sort()).toEqual([...names].sort());
    names.forEach((name, i) => {
      const decoded = PNG.sync.read(Buffer.from(entries[name]!));
      expect(Buffer.from(decoded.data).equals(Buffer.from(frames[i]!.data))).toBe(true);
    });
    expect(centralDirectory(zip).map((r) => r.name)).toEqual(names);
  });

  it('is deterministic, even when the clock moves', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
      const first = zipEntries(inputs);
      vi.setSystemTime(new Date('2031-06-15T12:34:56Z'));
      const second = zipEntries(inputs);
      expect(Buffer.from(first).equals(Buffer.from(second))).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('refuses empty lists, duplicate names and names that would create folders or escape the archive', () => {
    expect(() => zipEntries([])).toThrow(/at least one/i);
    const one = inputs[0]!;
    expect(() => zipEntries([one, { ...one }])).toThrow(/duplicate/i);
    for (const name of ['', 'a/b.png', '../x.png', 'dir/', 'a\\b.png', '/abs.png', '..']) {
      expect(() => zipEntries([{ name, data: one.data }])).toThrow(/entry name/i);
    }
  });
});
