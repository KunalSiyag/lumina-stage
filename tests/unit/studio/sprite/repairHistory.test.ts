import 'fake-indexeddb/auto';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BYOK_STORAGE_KEY, setLedgerHook } from '../../../../src/shared/gemini';
import { rgbaHash } from '../../../../src/shared/image/hash';
import { cloneImage, createImage, type Box, type RgbaImage } from '../../../../src/shared/image/rgba';
import { deleteStudioDatabase, loadProject, saveProject } from '../../../../src/shared/store';
import { decodeLoadedProject, encodeSpriteProject } from '../../../../src/studio/library/projectCodec';
import type { SampleManifest } from '../../../../src/studio/samples/manifest';
import { buildSampleSpriteProject } from '../../../../src/studio/samples/sampleProject';
import {
  applyLocalCellOperation,
  applyLocalCellPatch,
  generateRepair,
  redoRepair,
  selectRepairCell,
  selectRepairStrip,
  undoRepair,
} from '../../../../src/studio/sprite/repairActions';
import { useRepairFlow } from '../../../../src/studio/sprite/repairFlow';
import { historySnapshot, useRepairHistory } from '../../../../src/studio/sprite/repairHistory';
import { createClipFromStrip } from '../../../../src/studio/sprite/editorActions';
import { useEditorFlow } from '../../../../src/studio/sprite/editorFlow';
import { spriteSnapshot } from '../../../../src/studio/sprite/snapshots';
import { inspectAnchor } from '../../../../src/studio/sprite/pipeline';
import { useSprite } from '../../../../src/studio/sprite/spriteStore';
import { useStripFlow } from '../../../../src/studio/sprite/stripFlow';
import { adoptStrip } from '../../../../src/studio/sprite/stripImport';
import { applyStripManualBoxes, ensureSlice, sliceView } from '../../../../src/studio/sprite/stripSlicing';
import { inProcessPipelineClient } from '../../../fixtures/pipeline-worker';

vi.mock('../../../../src/shared/pipeline/workers', async () => {
  const actual = await vi.importActual<typeof import('../../../../src/shared/pipeline/workers')>(
    '../../../../src/shared/pipeline/workers',
  );
  return { ...actual, createPipelineClient: () => inProcessPipelineClient() };
});

const FIXTURE_DIR = path.resolve(__dirname, '../../../../public/demo');
const IDLE_STRIP_PNG = fs.readFileSync(path.join(FIXTURE_DIR, 'fox-strip-idle.png'));
const ANCHOR_PNG = fs.readFileSync(path.join(FIXTURE_DIR, 'fox-anchor.png'));

function makeMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key: string) => map.get(key) ?? null,
    key: (index: number) => [...map.keys()][index] ?? null,
    removeItem: (key: string) => {
      map.delete(key);
    },
    setItem: (key: string, value: string) => {
      map.set(key, String(value));
    },
  };
}

/** Loads the 4-frame Fox Mechanic idle strip fixture into the project and creates an aligned 4-frame clip. */
async function setupFourFrameFixture(): Promise<{ stripId: string; clipId: string; boxes: Box[] }> {
  const client = inProcessPipelineClient();
  const [decodedAnchor, decodedStrip] = await Promise.all([
    client.call('decode', { bytes: new Uint8Array(ANCHOR_PNG) }),
    client.call('decode', { bytes: new Uint8Array(IDLE_STRIP_PNG) }),
  ]);
  const anchorStats = await inspectAnchor(decodedAnchor.image);

  useSprite.getState().stageCandidate({
    source: 'sample',
    label: 'Fox Mechanic',
    sampleId: 'fox-anchor',
    image: decodedAnchor.image,
    hash: decodedAnchor.hash,
    stats: anchorStats,
    createdAt: Date.now(),
  });
  useSprite.getState().approveCandidate();

  const strip = await adoptStrip({
    origin: 'sample',
    sampleId: 'fox-strip-idle',
    label: 'Fox Mechanic idle',
    image: decodedStrip.image,
    hash: decodedStrip.hash,
    requestedCount: 4,
  });
  await ensureSlice(strip.assetId);
  const view = sliceView(strip.assetId);
  if (!view?.result || view.result.boxes.length !== 4) {
    throw new Error(`Expected 4 sliced cells in fox-strip-idle, found ${view?.result?.boxes.length ?? 0}`);
  }
  const clipId = await createClipFromStrip(strip.assetId, { name: 'idle', fps: 8, loop: true });
  if (!clipId) throw new Error('Expected aligned idle clip from 4-frame fixture');
  await selectRepairStrip(strip.assetId);
  return { stripId: strip.assetId, clipId, boxes: view.result.boxes.map((b) => ({ ...b })) };
}

beforeEach(() => {
  vi.stubEnv('DEV', false);
  useSprite.getState().reset();
  useStripFlow.getState().reset();
  useEditorFlow.getState().reset();
  useRepairFlow.getState().reset();
  useRepairHistory.getState().reset();
  setLedgerHook(null);
});

afterEach(() => {
  setLedgerHook(null);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('VAL-SPRITE-010: repair history command, local byte restoration, and atomic failed mutations', () => {
  it('restores exact pre-edit RGBA bytes, selection, and cell geometry on Undo while keeping the other 3 cells byte-identical', async () => {
    const { stripId, clipId, boxes } = await setupFourFrameFixture();

    const targetCell = 1;
    await selectRepairCell(stripId, targetCell);

    const beforeStrip = cloneImage(useSprite.getState().strips.find((s) => s.assetId === stripId)!.image);
    const beforeStripHash = useSprite.getState().strips.find((s) => s.assetId === stripId)!.hash;
    const beforeCellHashes = [...sliceView(stripId)!.frameHashes];
    const beforeClipFrameHashes = [...useSprite.getState().clips.find((c) => c.id === clipId)!.frameHashes];
    const beforeBoxes = sliceView(stripId)!.result!.boxes.map((b) => ({ ...b }));
    const beforeSelection = {
      stripId: useRepairFlow.getState().selectedStripId,
      cellIndex: useRepairFlow.getState().selectedCellIndex,
    };

    expect(beforeCellHashes).toHaveLength(4);
    expect(beforeClipFrameHashes).toHaveLength(4);
    expect(beforeSelection).toEqual({ stripId, cellIndex: targetCell });

    // Build a deterministic local RGBA patch sized exactly to cell 1 (no generation stand-in).
    const box = boxes[targetCell]!;
    const deterministicPatch = createImage(box.w, box.h);
    for (let y = 0; y < box.h; y += 1) {
      for (let x = 0; x < box.w; x += 1) {
        const i = (y * box.w + x) * 4;
        deterministicPatch.data[i] = (x * 7 + y * 3) & 255;
        deterministicPatch.data[i + 1] = (y * 11 + 40) & 255;
        deterministicPatch.data[i + 2] = 210;
        deterministicPatch.data[i + 3] = x >= 4 && x < box.w - 4 && y >= 4 && y < box.h - 4 ? 255 : 0;
      }
    }

    const entry = await applyLocalCellPatch(stripId, targetCell, deterministicPatch, 'Deterministic RGBA cell edit');
    expect(entry).not.toBeNull();

    const editedStrip = useSprite.getState().strips.find((s) => s.assetId === stripId)!;
    const editedCellHashes = [...sliceView(stripId)!.frameHashes];
    const editedClipFrameHashes = [...useSprite.getState().clips.find((c) => c.id === clipId)!.frameHashes];

    // Edited cell changed; the other three cells stayed byte-identical.
    expect(editedStrip.hash).not.toBe(beforeStripHash);
    expect(editedCellHashes[targetCell]).not.toBe(beforeCellHashes[targetCell]);
    expect(editedClipFrameHashes[targetCell]).not.toBe(beforeClipFrameHashes[targetCell]);
    for (const untouched of [0, 2, 3]) {
      expect(editedCellHashes[untouched]).toBe(beforeCellHashes[untouched]);
      expect(editedClipFrameHashes[untouched]).toBe(beforeClipFrameHashes[untouched]);
    }

    // Verify every single strip byte outside cell 1's rectangle is untouched.
    let mismatchedOutsideBytes = 0;
    for (let y = 0; y < beforeStrip.height; y += 1) {
      for (let x = 0; x < beforeStrip.width; x += 1) {
        const inside = x >= box.x && x < box.x + box.w && y >= box.y && y < box.y + box.h;
        if (inside) continue;
        const idx = (y * beforeStrip.width + x) * 4;
        if (
          editedStrip.image.data[idx] !== beforeStrip.data[idx] ||
          editedStrip.image.data[idx + 1] !== beforeStrip.data[idx + 1] ||
          editedStrip.image.data[idx + 2] !== beforeStrip.data[idx + 2] ||
          editedStrip.image.data[idx + 3] !== beforeStrip.data[idx + 3]
        ) {
          mismatchedOutsideBytes += 1;
        }
      }
    }
    expect(mismatchedOutsideBytes).toBe(0);

    expect(historySnapshot().undoDepth).toBe(1);
    expect(historySnapshot().redoDepth).toBe(0);

    // Move selection away from cell 1 before invoking Undo so we prove Undo restores pre-edit selection too.
    await selectRepairCell(stripId, 3);
    expect(useRepairFlow.getState().selectedCellIndex).toBe(3);

    expect(undoRepair()).toBe(true);

    const undoneStrip = useSprite.getState().strips.find((s) => s.assetId === stripId)!;
    const undoneCellHashes = [...sliceView(stripId)!.frameHashes];
    const undoneClipFrameHashes = [...useSprite.getState().clips.find((c) => c.id === clipId)!.frameHashes];
    const undoneBoxes = sliceView(stripId)!.result!.boxes.map((b) => ({ ...b }));
    const undoneSelection = {
      stripId: useRepairFlow.getState().selectedStripId,
      cellIndex: useRepairFlow.getState().selectedCellIndex,
    };

    // Log hashes clearly for VAL-SPRITE-010 terminal evidence.
    console.info(
      JSON.stringify({
        assertion: 'VAL-SPRITE-010',
        strip: { before: beforeStripHash, edited: editedStrip.hash, undone: undoneStrip.hash },
        cells: [0, 1, 2, 3].map((i) => ({
          cell: i,
          before: beforeCellHashes[i],
          edited: editedCellHashes[i],
          undone: undoneCellHashes[i],
        })),
      }),
    );

    expect(undoneStrip.hash).toBe(beforeStripHash);
    expect(await rgbaHash(undoneStrip.image)).toBe(beforeStripHash);
    expect(
      Buffer.compare(
        Buffer.from(undoneStrip.image.data.buffer, undoneStrip.image.data.byteOffset, undoneStrip.image.data.byteLength),
        Buffer.from(beforeStrip.data.buffer, beforeStrip.data.byteOffset, beforeStrip.data.byteLength),
      ),
    ).toBe(0);
    expect(undoneCellHashes).toEqual(beforeCellHashes);
    expect(undoneClipFrameHashes).toEqual(beforeClipFrameHashes);
    expect(undoneBoxes).toEqual(beforeBoxes);
    expect(undoneSelection).toEqual(beforeSelection);
    expect(spriteSnapshot().repair.selectedBox).toEqual(beforeBoxes[targetCell]);
    expect(historySnapshot().undoDepth).toBe(0);
    expect(historySnapshot().redoDepth).toBe(1);

    // Redo re-applies the exact edit strictly inside cell 1.
    expect(redoRepair()).toBe(true);
    expect(sliceView(stripId)!.frameHashes).toEqual(editedCellHashes);
    expect(historySnapshot().undoDepth).toBe(1);
    expect(historySnapshot().redoDepth).toBe(0);
  });

  it('restricts local cell operations (flip-h, shift, clean-alpha) strictly to the selected cell and undoes byte-for-byte', async () => {
    const { stripId } = await setupFourFrameFixture();
    await selectRepairCell(stripId, 2);

    const beforeHashes = [...sliceView(stripId)!.frameHashes];
    await applyLocalCellOperation(stripId, 2, { kind: 'flip-h' }, 'Flip cell #3 horizontally');
    const afterFlip = [...sliceView(stripId)!.frameHashes];

    expect(afterFlip[2]).not.toBe(beforeHashes[2]);
    expect(afterFlip[0]).toBe(beforeHashes[0]);
    expect(afterFlip[1]).toBe(beforeHashes[1]);
    expect(afterFlip[3]).toBe(beforeHashes[3]);

    await applyLocalCellOperation(stripId, 2, { kind: 'shift', dx: 4, dy: 0 }, 'Nudge cell #3 right 4 px');
    expect(historySnapshot().undoDepth).toBe(2);

    expect(undoRepair()).toBe(true);
    expect(sliceView(stripId)!.frameHashes).toEqual(afterFlip);
    expect(undoRepair()).toBe(true);
    expect(sliceView(stripId)!.frameHashes).toEqual(beforeHashes);
    expect(historySnapshot().undoDepth).toBe(0);
  });

  it('creates zero undoable mutations when a remote repair fails (429 quota or missing key)', async () => {
    const { stripId, clipId } = await setupFourFrameFixture();
    await selectRepairCell(stripId, 1);

    const beforeStripHash = useSprite.getState().strips.find((s) => s.assetId === stripId)!.hash;
    const beforeCellHashes = [...sliceView(stripId)!.frameHashes];
    const beforeClipFrameHashes = [...useSprite.getState().clips.find((c) => c.id === clipId)!.frameHashes];
    const beforeBoxes = sliceView(stripId)!.result!.boxes.map((b) => ({ ...b }));

    // 1) Missing key fails locally with zero history changes.
    const storage = makeMemoryStorage();
    vi.stubGlobal('localStorage', storage);
    const fetchSpy = vi.fn(() => Promise.reject(new Error('Must not fetch without key')));
    vi.stubGlobal('fetch', fetchSpy);

    await generateRepair();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(useRepairFlow.getState().generation.failure?.kind).toBe('missing_key');
    expect(historySnapshot().undoDepth).toBe(0);
    expect(historySnapshot().redoDepth).toBe(0);

    // 2) Real HTTP 429 quota failure sends once, does not retry, and adds zero history entries.
    storage.setItem(BYOK_STORAGE_KEY, 'zero-quota-test-key');
    const quotaFetch = vi.fn(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            error: {
              code: 'too_many_requests',
              message: 'You exceeded your current quota for free tier requests, limit: 0 for gemini-nano-banana-3.',
            },
          }),
          { status: 429, headers: { 'content-type': 'application/json' } },
        ),
      ),
    );
    vi.stubGlobal('fetch', quotaFetch);

    await generateRepair();
    expect(quotaFetch).toHaveBeenCalledTimes(1);
    expect(useRepairFlow.getState().generation.status).toBe('failed');
    expect(useRepairFlow.getState().generation.failure).toMatchObject({
      kind: 'quota',
      status: 429,
      code: 'too_many_requests',
      noPaidAccess: true,
    });

    expect(historySnapshot().undoDepth).toBe(0);
    expect(historySnapshot().redoDepth).toBe(0);
    expect(useSprite.getState().strips.find((s) => s.assetId === stripId)!.hash).toBe(beforeStripHash);
    expect(sliceView(stripId)!.frameHashes).toEqual(beforeCellHashes);
    expect(useSprite.getState().clips.find((c) => c.id === clipId)!.frameHashes).toEqual(beforeClipFrameHashes);
    expect(sliceView(stripId)!.result!.boxes).toEqual(beforeBoxes);
    expect(useRepairFlow.getState().selectedCellIndex).toBe(1);

    // 3) Existing undo stack entries stay completely untouched across a subsequent failed remote repair.
    await applyLocalCellOperation(stripId, 1, { kind: 'flip-h' }, 'Flip cell #2');
    const afterFlipStripHash = useSprite.getState().strips.find((s) => s.assetId === stripId)!.hash;
    expect(historySnapshot().undoDepth).toBe(1);

    await generateRepair();
    expect(quotaFetch).toHaveBeenCalledTimes(2);
    expect(historySnapshot().undoDepth).toBe(1);
    expect(historySnapshot().redoDepth).toBe(0);
    expect(useSprite.getState().strips.find((s) => s.assetId === stripId)!.hash).toBe(afterFlipStripHash);
  });
});

function fillBlock(image: RgbaImage, x: number, y: number, w: number, h: number, rgba: readonly [number, number, number, number]): void {
  for (let row = y; row < y + h; row += 1) {
    for (let col = x; col < x + w; col += 1) {
      if (col < 0 || row < 0 || col >= image.width || row >= image.height) continue;
      const i = (row * image.width + col) * 4;
      image.data[i] = rgba[0];
      image.data[i + 1] = rgba[1];
      image.data[i + 2] = rgba[2];
      image.data[i + 3] = rgba[3];
    }
  }
}

function countColor(image: RgbaImage, rgba: readonly [number, number, number, number]): number {
  let hits = 0;
  for (let i = 0; i < image.data.length; i += 4) {
    if (
      image.data[i] === rgba[0] &&
      image.data[i + 1] === rgba[1] &&
      image.data[i + 2] === rgba[2] &&
      image.data[i + 3] === rgba[3]
    ) {
      hits += 1;
    }
  }
  return hits;
}

describe('repairActions.updateLinkedClips shared-cell growth without sourceFrames', () => {
  afterEach(async () => {
    await deleteStudioDatabase();
  });

  it('uses the patched strip when shared-cell growth triggers on a hydrated saved clip lacking sourceFrames, and Undo restores prior state', async () => {
    const client = inProcessPipelineClient();

    // 40px-tall anchor so scale = 1 on 40px figures.
    const anchorImg = createImage(64, 64);
    fillBlock(anchorImg, 12, 12, 40, 40, [40, 140, 220, 255]);
    const anchorHash = await rgbaHash(anchorImg);
    const anchorStats = await inspectAnchor(anchorImg);
    useSprite.getState().stageCandidate({
      source: 'upload',
      label: 'Synthetic anchor',
      image: anchorImg,
      hash: anchorHash,
      stats: anchorStats,
      createdAt: Date.now(),
    });
    useSprite.getState().approveCandidate();

    // 384x128 strip with 3 figures (40x40 each) inside larger 80x96 manual boxes so median height stays 40 (scale=1) when cell 0 grows.
    const stripImg = createImage(384, 128);
    fillBlock(stripImg, 28, 48, 40, 40, [30, 170, 80, 255]); // cell 0 initial green figure
    fillBlock(stripImg, 156, 48, 40, 40, [30, 110, 210, 255]); // cell 1 blue figure
    fillBlock(stripImg, 284, 48, 40, 40, [210, 140, 30, 255]); // cell 2 amber figure
    const stripHash = await rgbaHash(stripImg);
    const strip = await adoptStrip({
      origin: 'upload',
      label: 'synthetic-growth.png',
      image: stripImg,
      hash: stripHash,
      requestedCount: 3,
    });
    await ensureSlice(strip.assetId);

    const manualBoxes: Box[] = [
      { x: 8, y: 8, w: 80, h: 96 },
      { x: 136, y: 8, w: 80, h: 96 },
      { x: 264, y: 8, w: 80, h: 96 },
    ];
    await applyStripManualBoxes(strip.assetId, manualBoxes);

    const clipId = await createClipFromStrip(strip.assetId, { name: 'cycle', fps: 8, loop: true });
    expect(clipId).not.toBeNull();

    // Round-trip through real persistence + hydration so clip.sourceFrames is genuinely undefined.
    const encoded = await encodeSpriteProject(
      useSprite.getState(),
      useStripFlow.getState().slices,
      { background: 'checker', zoom: 'fit', showGuides: false, frameIndex: 0 },
      null,
    );
    await saveProject(encoded.project, { assets: encoded.assets, prune: true, makeActive: true });
    const loaded = await loadProject(encoded.project.id);
    expect(loaded).not.toBeNull();
    const hydrated = await decodeLoadedProject(loaded!, { client });
    useSprite.getState().hydrateProject(hydrated.state);
    useStripFlow.setState({ slices: hydrated.slices });
    useRepairFlow.getState().reset();
    useRepairHistory.getState().reset();

    const hydratedClip = useSprite.getState().clips.find((c) => c.id === clipId)!;
    expect(hydratedClip.sourceFrames).toBeUndefined();

    const beforeCell = { ...useSprite.getState().alignment.cell! };
    expect(beforeCell).toEqual({ w: 48, h: 48 });
    const beforeStrip = cloneImage(useSprite.getState().strips.find((s) => s.assetId === strip.assetId)!.image);
    const beforeStripHash = useSprite.getState().strips.find((s) => s.assetId === strip.assetId)!.hash;
    const beforeFrameHashes = [...hydratedClip.frameHashes];

    // Deterministic local patch filling 72x88 inside cell 0 (80x96) with bright magenta -> overflows 48x48 shared cell.
    const MAGENTA: readonly [number, number, number, number] = [230, 35, 195, 255];
    const GREEN: readonly [number, number, number, number] = [30, 170, 80, 255];
    const patch = createImage(80, 96);
    fillBlock(patch, 4, 4, 72, 88, MAGENTA);

    await selectRepairStrip(strip.assetId);
    await selectRepairCell(strip.assetId, 0);
    const entry = await applyLocalCellPatch(strip.assetId, 0, patch, 'Expand hydrated cell #1');
    expect(entry).not.toBeNull();

    const afterCell = useSprite.getState().alignment.cell!;
    const afterClip = useSprite.getState().clips.find((c) => c.id === clipId)!;

    // Shared cell must have grown to hold the 72x88 patched figure, and aligned frame 0 must show magenta, not stale green.
    expect(afterCell.w).toBeGreaterThanOrEqual(72);
    expect(afterCell.h).toBeGreaterThanOrEqual(88);
    expect(afterClip.frames[0]!.width).toBe(afterCell.w);
    expect(afterClip.frames[0]!.height).toBe(afterCell.h);
    expect(afterClip.frames[1]!.width).toBe(afterCell.w);
    expect(afterClip.frames[1]!.height).toBe(afterCell.h);
    expect(spriteSnapshot().align.consistentCell).toBe(true);
    expect(countColor(afterClip.frames[0]!, MAGENTA)).toBe(72 * 88);
    expect(countColor(afterClip.frames[0]!, GREEN)).toBe(0);
    expect(afterClip.frameHashes[0]).not.toBe(beforeFrameHashes[0]);

    const patchedFrameHashes = [...afterClip.frameHashes];
    const patchedCell = { ...afterCell };

    // Local Undo must restore exact prior cell size, prior strip bytes, and prior clip frame hashes.
    expect(undoRepair()).toBe(true);
    const undoneStrip = useSprite.getState().strips.find((s) => s.assetId === strip.assetId)!;
    const undoneClip = useSprite.getState().clips.find((c) => c.id === clipId)!;
    expect(useSprite.getState().alignment.cell).toEqual(beforeCell);
    expect(undoneStrip.hash).toBe(beforeStripHash);
    expect(
      Buffer.compare(
        Buffer.from(undoneStrip.image.data.buffer, undoneStrip.image.data.byteOffset, undoneStrip.image.data.byteLength),
        Buffer.from(beforeStrip.data.buffer, beforeStrip.data.byteOffset, beforeStrip.data.byteLength),
      ),
    ).toBe(0);
    expect(undoneClip.frameHashes).toEqual(beforeFrameHashes);
    expect(countColor(undoneClip.frames[0]!, GREEN)).toBe(40 * 40);
    expect(countColor(undoneClip.frames[0]!, MAGENTA)).toBe(0);

    // Redo re-applies the grown cell and exact patched frame hashes.
    expect(redoRepair()).toBe(true);
    expect(useSprite.getState().alignment.cell).toEqual(patchedCell);
    expect(useSprite.getState().clips.find((c) => c.id === clipId)!.frameHashes).toEqual(patchedFrameHashes);
  }, 30_000);

  it('uses the patched strip when shared-cell growth triggers on an adopted sample project clip lacking sourceFrames', async () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(FIXTURE_DIR, 'manifest.json'), 'utf8')) as SampleManifest;
    vi.stubGlobal('fetch', (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const rel = url.replace(/^demo\//, '');
      const bytes = fs.readFileSync(path.join(FIXTURE_DIR, rel));
      return Promise.resolve(new Response(new Uint8Array(bytes), { status: 200 }));
    });

    const client = inProcessPipelineClient();
    const sample = await buildSampleSpriteProject({ manifest, client });
    const anchorStats = await inspectAnchor(sample.anchor.image);
    useSprite.getState().adoptSampleProject(sample, anchorStats);

    // Confirm adopted sample clips genuinely lack sourceFrames.
    expect(useSprite.getState().clips.every((clip) => clip.sourceFrames === undefined)).toBe(true);

    // Switch horizontal mode to alpha-centroid without populating sourceFrames so an asymmetric local patch forces cell growth.
    useSprite.getState().setAlignmentSettings({ horizontal: 'alpha-centroid' });

    const idleClipBefore = useSprite.getState().clips.find((c) => c.name === 'idle')!;
    const stripId = idleClipBefore.stripAssetId!;
    await ensureSlice(stripId);
    await selectRepairStrip(stripId);
    await selectRepairCell(stripId, 1);

    const beforeCell = { ...useSprite.getState().alignment.cell! };
    const beforeStrip = cloneImage(useSprite.getState().strips.find((s) => s.assetId === stripId)!.image);
    const beforeStripHash = useSprite.getState().strips.find((s) => s.assetId === stripId)!.hash;
    const beforeHashesByClip = new Map(useSprite.getState().clips.map((c) => [c.id, [...c.frameHashes]]));

    // Build an asymmetric patch inside cell 1's exact auto-box: heavy left block + far-right marker pushes
    // alpha-centroid far left so right edge exceeds beforeCell.w -> !aligned.fits -> full realign.
    const box = sliceView(stripId)!.result!.boxes[1]!;
    const CYAN_MARKER: readonly [number, number, number, number] = [20, 245, 235, 255];
    const asymmetricPatch = createImage(box.w, box.h);
    fillBlock(asymmetricPatch, 0, 0, Math.max(16, Math.floor(box.w * 0.25)), box.h, CYAN_MARKER);
    fillBlock(asymmetricPatch, box.w - 8, Math.floor(box.h / 2) - 4, 8, 8, CYAN_MARKER);

    const entry = await applyLocalCellPatch(stripId, 1, asymmetricPatch, 'Asymmetric patch forcing shared-cell growth');
    expect(entry).not.toBeNull();

    const afterCell = useSprite.getState().alignment.cell!;
    const idleClipAfter = useSprite.getState().clips.find((c) => c.name === 'idle')!;
    expect(afterCell.w).toBeGreaterThan(beforeCell.w);
    expect(spriteSnapshot().align.consistentCell).toBe(true);
    expect(useSprite.getState().clips.every((c) => c.frames.every((f) => f.width === afterCell.w && f.height === afterCell.h))).toBe(true);
    expect(countColor(idleClipAfter.frames[1]!, CYAN_MARKER)).toBeGreaterThan(500);
    expect(idleClipAfter.frameHashes[1]).not.toBe(beforeHashesByClip.get(idleClipBefore.id)![1]);

    // Undo restores exact prior cell, strip bytes, and every clip's pre-edit frame hashes.
    expect(undoRepair()).toBe(true);
    expect(useSprite.getState().alignment.cell).toEqual(beforeCell);
    const undoneStrip = useSprite.getState().strips.find((s) => s.assetId === stripId)!;
    expect(undoneStrip.hash).toBe(beforeStripHash);
    expect(
      Buffer.compare(
        Buffer.from(undoneStrip.image.data.buffer, undoneStrip.image.data.byteOffset, undoneStrip.image.data.byteLength),
        Buffer.from(beforeStrip.data.buffer, beforeStrip.data.byteOffset, beforeStrip.data.byteLength),
      ),
    ).toBe(0);
    for (const clip of useSprite.getState().clips) {
      expect(clip.frameHashes).toEqual(beforeHashesByClip.get(clip.id));
    }
  }, 40_000);
});
