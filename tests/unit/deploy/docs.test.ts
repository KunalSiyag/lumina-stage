import { existsSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { PNG } from 'pngjs';

/*
 * VAL-DEPLOY-005: refreshed docs and media have no broken local references.
 * Scans README.md and every Markdown file directly under docs/ for local links and
 * media references, then checks each target exists, is nonempty, and decodes
 * (PNG via pngjs, GIF/JPEG via structural parsers, MP4/WebM via container probes).
 * Also asserts the README documents the hub/stage routes, keyless sample use,
 * BYOK behavior on static hosts, and the Pages URL/deploy process.
 */

const REPO_ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const README_PATH = path.join(REPO_ROOT, 'README.md');
const README = readFileSync(README_PATH, 'utf8');

interface Ref {
  doc: string;
  /** The reference target exactly as written in the document. */
  raw: string;
  /** Absolute path of the target on disk. */
  file: string;
}

/** Every local file target referenced by one document, resolved against its directory. */
function extractFileRefs(docPath: string): Ref[] {
  const text = readFileSync(docPath, 'utf8');
  const targets = new Set<string>();
  const patterns = [
    /(?:!?)\[[^\]]*\]\(([^)]+)\)/g, // markdown links and images
    /(?:src|href)=["']([^"']+)["']/g, // HTML img/video/a attributes
  ];
  for (const re of patterns) {
    let match: RegExpExecArray | null;
    while ((match = re.exec(text)) !== null) {
      const raw = (match[1] ?? '').trim();
      if (!raw) continue;
      if (/\s/.test(raw)) {
        throw new Error(`${docPath}: reference target contains whitespace: ${raw}`);
      }
      if (/^[a-z][a-z0-9+.-]*:/i.test(raw)) continue; // http(s), mailto, data — not local files
      if (raw.startsWith('#')) continue; // same-document anchor, checked separately
      const file = raw.split('#')[0] ?? raw;
      if (file) targets.add(file);
    }
  }
  return [...targets].map((raw) => ({
    doc: path.basename(docPath),
    raw,
    file: path.resolve(path.dirname(docPath), raw),
  }));
}

/** Same-document anchors (`](#x)` or `href="#x"`). */
function extractAnchors(text: string): string[] {
  const anchors = new Set<string>();
  const re = /(?:\[[^\]]*\]\(|href=["'])#([^)\s"']+)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    const anchor = match[1] ?? '';
    if (anchor) anchors.add(anchor);
  }
  return [...anchors];
}

function slugifyHeading(heading: string): string {
  return heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .replace(/\s+/g, '-');
}

/** ATX headings outside fenced code blocks. */
function documentHeadings(text: string): string[] {
  const headings: string[] = [];
  let inFence = false;
  for (const line of text.split('\n')) {
    if (line.trim().startsWith('```')) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const match = /^(#{1,6})\s+(.*)$/.exec(line);
    if (match) headings.push(match[2] ?? '');
  }
  return headings;
}

function decodePng(buffer: Buffer): { width: number; height: number } {
  const png = PNG.sync.read(buffer);
  if (png.width <= 0 || png.height <= 0) throw new Error('PNG reports nonpositive dimensions');
  if (png.data.length !== png.width * png.height * 4) {
    throw new Error('PNG RGBA payload does not match its dimensions');
  }
  return { width: png.width, height: png.height };
}

/** Walks every GIF block: header, color tables, extensions, image descriptors, trailer. */
function decodeGif(buffer: Buffer): { width: number; height: number; frames: number } {
  const magic = buffer.toString('latin1', 0, 6);
  if (magic !== 'GIF87a' && magic !== 'GIF89a') throw new Error(`bad GIF magic ${JSON.stringify(magic)}`);
  const width = buffer.readUInt16LE(6);
  const height = buffer.readUInt16LE(8);
  const flags = buffer.readUInt8(10);
  if (width <= 0 || height <= 0) throw new Error('GIF has nonpositive screen size');
  let pos = 13;
  if ((flags & 0x80) !== 0) pos += 3 * (2 << (flags & 0x07)); // global color table
  let frames = 0;
  for (;;) {
    if (pos >= buffer.length) throw new Error('GIF truncated before trailer');
    const introducer = buffer.readUInt8(pos);
    pos += 1;
    if (introducer === 0x3b) return { width, height, frames }; // trailer
    if (introducer === 0x21) {
      // extension: label byte, then data sub-blocks terminated by a zero byte
      pos += 1;
      let size = buffer.readUInt8(pos);
      pos += 1;
      while (size > 0) {
        pos += size;
        if (pos >= buffer.length) throw new Error('GIF truncated inside an extension');
        size = buffer.readUInt8(pos);
        pos += 1;
      }
      continue;
    }
    if (introducer === 0x2c) {
      const x = buffer.readUInt16LE(pos);
      const y = buffer.readUInt16LE(pos + 2);
      const w = buffer.readUInt16LE(pos + 4);
      const h = buffer.readUInt16LE(pos + 6);
      const descriptorFlags = buffer.readUInt8(pos + 8);
      pos += 9;
      if (x + w > width || y + h > height) {
        throw new Error(`GIF frame ${x},${y} ${w}x${h} escapes the ${width}x${height} screen`);
      }
      if ((descriptorFlags & 0x80) !== 0) pos += 3 * (2 << (descriptorFlags & 0x07)); // local color table
      const lzwMinCodeSize = buffer.readUInt8(pos);
      pos += 1;
      if (lzwMinCodeSize < 2 || lzwMinCodeSize > 11) {
        throw new Error(`GIF LZW min code size out of range: ${lzwMinCodeSize}`);
      }
      let size = buffer.readUInt8(pos);
      pos += 1;
      while (size > 0) {
        pos += size;
        if (pos >= buffer.length) throw new Error('GIF truncated inside image data');
        size = buffer.readUInt8(pos);
        pos += 1;
      }
      frames += 1;
      continue;
    }
    throw new Error(`unknown GIF block introducer 0x${introducer.toString(16)} at ${pos - 1}`);
  }
}

/** Walks JPEG markers from SOI to the first SOF and reads its dimensions. */
function decodeJpeg(buffer: Buffer): { width: number; height: number } {
  if (buffer.length < 4 || buffer.readUInt16BE(0) !== 0xffd8) throw new Error('missing JPEG SOI marker');
  let pos = 2;
  while (pos + 4 <= buffer.length) {
    if (buffer.readUInt8(pos) !== 0xff) throw new Error(`expected a JPEG marker at ${pos}`);
    const marker = buffer.readUInt8(pos + 1);
    pos += 2;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue; // standalone markers
    if (pos + 2 > buffer.length) throw new Error('JPEG segment length truncated');
    const length = buffer.readUInt16BE(pos);
    if (length < 2 || pos + length > buffer.length) throw new Error('JPEG segment overruns the file');
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      const height = buffer.readUInt16BE(pos + 3);
      const width = buffer.readUInt16BE(pos + 5);
      if (width <= 0 || height <= 0) throw new Error('JPEG SOF reports nonpositive dimensions');
      return { width, height };
    }
    if (marker === 0xda) throw new Error('JPEG reached image data before any SOF segment');
    pos += length;
  }
  throw new Error('JPEG truncated before any SOF segment');
}

function probeMp4(buffer: Buffer): { durationSec: number; firstBox: string } {
  const boxes: string[] = [];
  let moov: Buffer | null = null;
  let pos = 0;
  while (pos < buffer.length) {
    if (pos + 8 > buffer.length) throw new Error(`MP4 box header truncated at ${pos}`);
    let size = buffer.readUInt32BE(pos);
    const type = buffer.toString('latin1', pos + 4, pos + 8);
    if (size === 0) size = buffer.length - pos; // box extends to end of file
    if (size === 1) size = Number(buffer.readBigUInt64BE(pos + 8)); // 64-bit largesize
    if (size < 8 || pos + size > buffer.length) throw new Error(`bad MP4 box ${type} at ${pos}`);
    boxes.push(type);
    if (type === 'moov') moov = buffer.subarray(pos + 8, pos + size);
    pos += size;
  }
  const firstBox = boxes[0] ?? '(none)';
  if (firstBox !== 'ftyp') throw new Error(`MP4 first box is ${firstBox}, not ftyp`);
  if (!moov) throw new Error('MP4 has no moov box');
  let durationSec = 0;
  let mpos = 0;
  while (mpos + 8 <= moov.length) {
    const msize = moov.readUInt32BE(mpos);
    const mtype = moov.toString('latin1', mpos + 4, mpos + 8);
    if (msize < 8 || mpos + msize > moov.length) throw new Error(`bad moov child box ${mtype}`);
    if (mtype === 'mvhd') {
      const p = mpos + 8;
      const version = moov.readUInt8(p);
      const timescale =
        version === 1 ? moov.readUInt32BE(p + 20) : moov.readUInt32BE(p + 12);
      const duration =
        version === 1 ? Number(moov.readBigUInt64BE(p + 24)) : moov.readUInt32BE(p + 16);
      if (timescale <= 0) throw new Error('MP4 mvhd timescale is not positive');
      durationSec = duration / timescale;
      break;
    }
    mpos += msize;
  }
  if (!(durationSec > 0)) throw new Error('MP4 moov has no usable mvhd duration');
  return { durationSec, firstBox };
}

function probeWebm(buffer: Buffer): void {
  if (buffer.length < 4 || buffer.readUInt32BE(0) !== 0x1a45dfa3) {
    throw new Error('missing WebM/EBML magic 0x1A45DFA3');
  }
}

const docPaths = (() => {
  const docsDir = path.join(REPO_ROOT, 'docs');
  const names = existsSync(docsDir) ? readdirSync(docsDir).filter((n) => n.endsWith('.md')) : [];
  return [README_PATH, ...names.map((n) => path.join(docsDir, n))];
})();

const allRefs = docPaths.flatMap((doc) => extractFileRefs(doc));
const imageRefs = allRefs.filter((r) => /\.(png|jpe?g|gif)$/i.test(r.file));
const videoRefs = allRefs.filter((r) => /\.(mp4|m4v|webm)$/i.test(r.file));

const imageReports = imageRefs.map((ref) => {
  const buffer = readFileSync(ref.file);
  if (/\.gif$/i.test(ref.file)) {
    const gif = decodeGif(buffer);
    return `${ref.raw}: GIF ${gif.width}x${gif.height}, ${gif.frames} frame(s)`;
  }
  if (/\.png$/i.test(ref.file)) {
    const png = decodePng(buffer);
    return `${ref.raw}: PNG ${png.width}x${png.height}`;
  }
  const jpeg = decodeJpeg(buffer);
  return `${ref.raw}: JPEG ${jpeg.width}x${jpeg.height}`;
});

const videoReports = videoRefs.map((ref) => {
  const buffer = readFileSync(ref.file);
  if (/\.webm$/i.test(ref.file)) {
    probeWebm(buffer);
    return `${ref.raw}: WebM (EBML magic ok)`;
  }
  const mp4 = probeMp4(buffer);
  return `${ref.raw}: MP4 ${mp4.durationSec.toFixed(1)}s`;
});

describe('local references in README and docs/*.md (VAL-DEPLOY-005)', () => {
  it('scans the README and finds a real reference population', () => {
    expect(docPaths.map((d) => path.basename(d))).toContain('README.md');
    expect(allRefs.length).toBeGreaterThanOrEqual(15);
    expect(imageRefs.length).toBeGreaterThanOrEqual(13);
  });

  it('every local reference exists and is nonempty', () => {
    const broken = allRefs.filter((ref) => !existsSync(ref.file) || statSync(ref.file).size === 0);
    expect(broken.map((ref) => `${ref.doc} -> ${ref.raw}`).join('\n')).toBe('');
  });

  it('every referenced PNG/JPEG/GIF decodes', () => {
    expect(imageReports.length).toBe(imageRefs.length);
    expect(imageReports.join('\n')).toContain('docs/media/studio-overview.png');
  });

  it('every referenced MP4/WebM probes successfully', () => {
    expect(videoRefs.length).toBeGreaterThanOrEqual(1);
    expect(videoReports.join('\n')).toContain('docs/media/studio-demo.mp4');
  });

  it('same-document anchors resolve to real headings', () => {
    const anchors = extractAnchors(README);
    expect(anchors.length).toBeGreaterThanOrEqual(1);
    const slugs = new Set(documentHeadings(README).map(slugifyHeading));
    const broken = anchors.filter((a) => !slugs.has(a));
    expect(broken.join(', ')).toBe('');
  });

  it('the extractor resolves links relative to each document directory', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'lumina-docs-scan-'));
    const doc = path.join(dir, 'guide.md');
    writeFileSync(doc, '[media](media/shot.png) <img src="hero.gif" /> [web](https://example.com) [top](#top)\n');
    writeFileSync(path.join(dir, 'media-check.txt'), 'placeholder so the dir exists');
    const refs = extractFileRefs(doc);
    expect(refs.map((r) => r.raw).sort()).toEqual(['hero.gif', 'media/shot.png']);
    expect(refs[0]?.file.startsWith(dir)).toBe(true);
    expect(extractAnchors(readFileSync(doc, 'utf8'))).toEqual(['top']);
  });
});

describe('README documentation text (VAL-DEPLOY-005)', () => {
  it('documents the hub at / and the stage at /stage.html', () => {
    expect(README).toContain('http://localhost:5190/');
    expect(README).toContain('http://localhost:5190/stage.html');
    expect(README).toContain('`/#/sprites`');
    expect(README).toContain('`/stage.html`');
  });

  it('documents keyless sample use', () => {
    expect(README).toMatch(/keyless|without an API key/i);
    expect(README).toMatch(/sample library/i);
  });

  it('documents BYOK storage and static-host behavior honestly', () => {
    expect(README).toMatch(/BYOK/);
    expect(README).toContain('localStorage');
    expect(README).toContain('`x-goog-api-key`');
    expect(README).toMatch(/never requests\s+`\/api\/\*`/);
    expect(README).toMatch(/never retried automatically/);
    expect(README).toContain('300 s');
    expect(README).toMatch(/free tier/i);
  });

  it('documents the GitHub Pages URL and deployment process', () => {
    expect(README).toContain('https://kunalsiyag.github.io/lumina-stage/');
    expect(README).toContain('https://kunalsiyag.github.io/lumina-stage/stage.html');
    expect(README).toContain('.github/workflows/pages.yml');
    expect(README).toContain('`npm ci`');
    expect(README).toMatch(/push to `main`/);
  });

  it('documents exactly the verified local commands', () => {
    const commands = [
      'npm install',
      'npm run dev',
      'npm run build',
      'npm run preview',
      'npm run typecheck',
      'npm run lint',
      'npm run test',
      'node scripts/verify-stage.mjs',
    ];
    for (const command of commands) expect(README).toContain(command);
  });

  it('marks live-generation commands as excluded from the validated set', () => {
    expect(README).toContain('GEMINI_API_KEY');
    expect(README).toMatch(/excluded from the validated command set/);
  });

  it('references only media that still exists', () => {
    expect(README).not.toContain('docs/media/demo.mp4');
    expect(README).not.toContain('docs/media/demo-preview.gif');
    expect(README).not.toMatch(/\(docs\/media\/demo\b/);
  });
});

describe('launch media in docs/media (VAL-DEPLOY-005)', () => {
  const media = (name: string) => path.join(REPO_ROOT, 'docs', 'media', name);

  it('ships a current overview image, referenced and decodable', () => {
    expect(README).toContain('docs/media/studio-overview.png');
    const overview = decodePng(readFileSync(media('studio-overview.png')));
    expect(overview.width).toBeGreaterThanOrEqual(800);
    expect(overview.height).toBeGreaterThanOrEqual(450);
  });

  it('ships an animated demo GIF, referenced and decodable', () => {
    expect(README).toContain('docs/media/studio-demo.gif');
    const gif = decodeGif(readFileSync(media('studio-demo.gif')));
    expect(gif.width).toBeGreaterThanOrEqual(400);
    expect(gif.height).toBeGreaterThanOrEqual(200);
    expect(gif.frames).toBeGreaterThanOrEqual(8);
  });

  it('ships a demo video, referenced and probeable', () => {
    expect(README).toContain('docs/media/studio-demo.mp4');
    const mp4 = probeMp4(readFileSync(media('studio-demo.mp4')));
    expect(mp4.firstBox).toBe('ftyp');
    expect(mp4.durationSec).toBeGreaterThanOrEqual(10);
  });

  it('keeps every referenced file under the media directory nonempty', () => {
    const stale = imageRefs
      .filter((r) => r.file.startsWith(path.join(REPO_ROOT, 'docs', 'media')))
      .filter((r) => statSync(r.file).size === 0);
    expect(stale.map((r) => r.raw).join(', ')).toBe('');
  });
});
