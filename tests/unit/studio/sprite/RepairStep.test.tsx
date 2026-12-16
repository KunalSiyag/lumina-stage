import 'fake-indexeddb/auto';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { PNG } from 'pngjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GEMINI_MODEL, saveByokKey, setLedgerHook } from '../../../../src/shared/gemini';
import { createImage } from '../../../../src/shared/image/rgba';
import { inspectBinaryMask } from '../../../../src/shared/pipeline/repair';
import { deleteStudioDatabase, installLedgerStore, listLedger } from '../../../../src/shared/store';
import { App } from '../../../../src/studio/App';
import { registerShellAutomation } from '../../../../src/studio/shell';
import { useSprite } from '../../../../src/studio/sprite/spriteStore';
import { inProcessPipelineClient } from '../../../fixtures/pipeline-worker';
import { pngBytes } from '../../../fixtures/synthetic';
import { resetStudio } from '../helpers';
import { jsonResponse } from '../../shared/gemini/helpers';
import { GOOGLE, interaction, SENTINEL, stubCanvas, stubFetch } from './wizardHelpers';

vi.mock('../../../../src/shared/pipeline/workers', async () => {
  const actual = await vi.importActual<typeof import('../../../../src/shared/pipeline/workers')>(
    '../../../../src/shared/pipeline/workers',
  );
  return { ...actual, createPipelineClient: () => inProcessPipelineClient() };
});

type Studio = {
  sprite: {
    step: string;
    projectId: string;
    strip: {
      activeId: string | null;
      sources: Array<{ assetId: string; hash: string; width: number; height: number }>;
    };
    slices: {
      active: {
        boxes: Array<{ x: number; y: number; w: number; h: number }>;
        frameHashes: string[];
      } | null;
    };
    repair: {
      selectedStripId: string | null;
      selectedCellIndex: number | null;
      selectedBox: { x: number; y: number; w: number; h: number } | null;
      mask: {
        cellIndex: number;
        width: number;
        height: number;
        hash: string;
        box: { x: number; y: number; w: number; h: number };
        inspection: { isBinary: boolean; isExactRectangle: boolean; invalidPixels: number; whitePixels: number };
      } | null;
      request: {
        background: string | null;
        mimeType: string;
        referenceCount: number;
        maskHash: string;
      } | null;
      generation: {
        status: string;
        attempts: number;
        failure: { kind: string; status: number | null; code: string | null; noPaidAccess: boolean } | null;
      };
      returned: { width: number; height: number; mimeType: string; byteLength: number } | null;
    };
    history: { undoDepth: number; redoDepth: number; canUndo: boolean; canRedo: boolean };
    ledger: {
      projectId: string;
      attempts: Array<{ operation: string; outcome: string; status: number | null }>;
      persisted: {
        projectEntries: Array<{ operation: string; httpStatus: number | null; code: string | null; chargedCostUsd: number }>;
        allEntries: Array<{ operation: string; httpStatus: number | null; code: string | null; chargedCostUsd: number }>;
      };
    };
  };
  read: {
    ledger: (projectId?: string) => ReturnType<typeof listLedger>;
  };
};

function studio(): Studio {
  return (window as unknown as { __studio: Studio }).__studio;
}

function quota429Response(): Response {
  return new Response(
    JSON.stringify({
      error: {
        code: 'too_many_requests',
        message: 'You exceeded your current quota, limit: 0 for model gemini-3.1-flash-image-preview.',
      },
    }),
    { status: 429, headers: { 'content-type': 'application/json' } },
  );
}

async function openRepairWithSampleStrip() {
  const user = userEvent.setup();
  render(<App />);
  expect(await screen.findByTestId('page-sprites')).toBeInTheDocument();

  // Approve sample anchor, import sample idle strip, then open Repair step.
  await user.click(screen.getByTestId('anchor-sample'));
  await waitFor(() => expect(screen.getByTestId('anchor-preview')).toHaveAttribute('data-kind', 'candidate'), {
    timeout: 20_000,
  });
  await user.click(screen.getByTestId('anchor-approve'));
  await user.click(within(screen.getByTestId('wizard-step-strips')).getByRole('button'));
  await user.click(screen.getByTestId('strip-sample-fox-strip-idle'));
  await waitFor(() => expect(screen.getByTestId('strip-slice')).toHaveAttribute('data-state', 'ready'), {
    timeout: 20_000,
  });
  await user.click(within(screen.getByTestId('wizard-step-repair')).getByRole('button'));
  await waitFor(() => expect(screen.getByTestId('repair-mask-panel')).toHaveAttribute('data-exact-rect', 'true'), {
    timeout: 20_000,
  });
  return user;
}

beforeEach(async () => {
  await deleteStudioDatabase().catch(() => undefined);
  resetStudio();
  registerShellAutomation();
  installLedgerStore();
  stubCanvas();
  window.location.hash = '#/sprites';
});

afterEach(async () => {
  setLedgerHook(null);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await deleteStudioDatabase().catch(() => undefined);
});

describe('RepairStep & CostLedgerPanel (VAL-SPRITE-009, VAL-SPRITE-010, VAL-SPRITE-012)', () => {
  it('VAL-SPRITE-009: builds a pure binary single-cell mask, posts base_image+mask+transparent PNG with no Api-Revision, and fails atomically on 429', async () => {
    saveByokKey(SENTINEL);
    const { googleCalls } = stubFetch(async () => quota429Response());

    const user = await openRepairWithSampleStrip();

    // Select cell #2 (index 1) specifically so we verify non-zero x offset in the mask.
    await user.click(screen.getByTestId('repair-cell-1'));
    await waitFor(() => expect(studio().sprite.repair.selectedCellIndex).toBe(1));
    await waitFor(() => expect(studio().sprite.repair.mask?.cellIndex).toBe(1), { timeout: 10_000 });

    const beforeStrip = studio().sprite.strip.sources[0]!;
    const beforeBoxes = studio().sprite.slices.active!.boxes;
    const selectedBox = beforeBoxes[1]!;
    const beforeFrameHashes = [...studio().sprite.slices.active!.frameHashes];

    expect(studio().sprite.repair.mask).toMatchObject({
      width: beforeStrip.width,
      height: beforeStrip.height,
      box: selectedBox,
      inspection: { isBinary: true, isExactRectangle: true, invalidPixels: 0 },
    });

    // Trigger masked repair with the zero-quota key.
    await user.click(screen.getByTestId('repair-generate'));

    await waitFor(() => expect(screen.getByTestId('repair-error')).toBeInTheDocument(), { timeout: 10_000 });
    expect(screen.getByTestId('repair-error')).toHaveAttribute('data-kind', 'quota');
    expect(screen.getByTestId('repair-error-kept')).toHaveTextContent('original strip');

    // Exactly one network call, no retry, no Api-Revision header.
    expect(googleCalls).toHaveLength(1);
    const call = googleCalls[0]!;
    expect(call.url).toBe(GOOGLE);
    const headerEntries = Object.entries((call.init.headers as Record<string, string>) ?? {});
    const headerNames = headerEntries.map(([k]) => k.toLowerCase());
    expect(headerNames).not.toContain('api-revision');
    expect(headerNames).toContain('x-goog-api-key');

    // Inspect the captured real POST body: base_image + mask + transparent PNG output.
    const body = JSON.parse(String(call.init.body)) as {
      model: string;
      input: Array<{
        type: string;
        data?: string;
        mime_type?: string;
        annotations?: Array<{ type: string; reference_type: string }>;
      }>;
      response_format: { mime_type: string; background?: string; image_size: string };
    };
    expect(body.model).toBe(GEMINI_MODEL);
    expect(body.response_format).toMatchObject({ mime_type: 'image/png', background: 'transparent', image_size: '2K' });

    const basePart = body.input.find(
      (part) => part.type === 'image' && part.annotations?.some((a) => a.reference_type === 'base_image'),
    );
    const maskPart = body.input.find(
      (part) => part.type === 'image' && part.annotations?.some((a) => a.reference_type === 'mask'),
    );
    expect(basePart?.data).toBeTruthy();
    expect(maskPart?.data).toBeTruthy();

    // Independently decode the sent mask PNG bytes via pngjs and verify exact binary dimensions & rectangle.
    const decodedMask = PNG.sync.read(Buffer.from(maskPart!.data!, 'base64'));
    expect(decodedMask.width).toBe(beforeStrip.width);
    expect(decodedMask.height).toBe(beforeStrip.height);
    const inspection = inspectBinaryMask({
      width: decodedMask.width,
      height: decodedMask.height,
      data: new Uint8ClampedArray(decodedMask.data),
    });
    expect(inspection.isBinary).toBe(true);
    expect(inspection.isExactRectangle).toBe(true);
    expect(inspection.invalidPixels).toBe(0);
    expect(inspection.whiteBounds).toEqual(selectedBox);
    expect(inspection.whitePixels).toBe(selectedBox.w * selectedBox.h);

    // Every original strip hash, frame hash, box, and undo history depth remained unchanged.
    expect(studio().sprite.strip.sources[0]!.hash).toBe(beforeStrip.hash);
    expect(studio().sprite.slices.active!.frameHashes).toEqual(beforeFrameHashes);
    expect(studio().sprite.slices.active!.boxes).toEqual(beforeBoxes);
    expect(studio().sprite.history.undoDepth).toBe(0);
    expect(studio().sprite.history.redoDepth).toBe(0);
  });

  it('answers missing_key locally without sending any network request or writing a ledger row', async () => {
    const { googleCalls } = stubFetch();
    const user = await openRepairWithSampleStrip();

    await user.click(screen.getByTestId('repair-generate'));
    await waitFor(() => expect(screen.getByTestId('repair-error')).toBeInTheDocument(), { timeout: 10_000 });
    expect(screen.getByTestId('repair-error')).toHaveAttribute('data-kind', 'missing_key');
    expect(googleCalls).toHaveLength(0);
    expect(screen.getByTestId('cost-ledger')).toHaveAttribute('data-count', '0');
    expect(studio().sprite.history.undoDepth).toBe(0);
  });

  it('keeps the paid bytes downloadable when a returned repair cannot be decoded, and commits nothing', async () => {
    saveByokKey(SENTINEL);
    // Signature + IHDR survive, the rest of the stream does not: a paid answer this browser cannot read.
    const undecodable = pngBytes(createImage(100, 100)).slice(0, 33);
    const { googleCalls } = stubFetch(async () =>
      jsonResponse(200, interaction(Buffer.from(undecodable).toString('base64'))),
    );
    const user = await openRepairWithSampleStrip();

    const beforeStrip = studio().sprite.strip.sources[0]!;
    const beforeBoxes = studio().sprite.slices.active!.boxes;
    const beforeFrameHashes = [...studio().sprite.slices.active!.frameHashes];

    await user.click(screen.getByTestId('repair-generate'));
    const banner = await screen.findByTestId('repair-error', {}, { timeout: 10_000 });

    // The failure stays honest: one request was sent, Google answered, this browser cannot read the bytes.
    expect(googleCalls).toHaveLength(1);
    expect(banner).toHaveAttribute('data-kind', 'no_image');
    expect(screen.getByTestId('repair-error-message')).toHaveTextContent(/Google returned an image this browser could not read/);
    expect(screen.getByTestId('repair-error-message')).toHaveTextContent(/Nothing was committed; you can download what came back/);
    expect(studio().sprite.repair.generation.status).toBe('failed');

    // What was paid for stays downloadable, with the size the PNG header declares.
    expect(screen.getByTestId('repair-generate-returned')).toHaveTextContent('Download what Google returned (100×100)');
    expect(studio().sprite.repair.returned).toMatchObject({ width: 100, height: 100, mimeType: 'image/png', byteLength: 33 });

    // Atomic failure: the strip, its boxes, its frames and the undo history are untouched.
    expect(studio().sprite.strip.sources[0]!.hash).toBe(beforeStrip.hash);
    expect(studio().sprite.slices.active!.boxes).toEqual(beforeBoxes);
    expect(studio().sprite.slices.active!.frameHashes).toEqual(beforeFrameHashes);
    expect(studio().sprite.history.undoDepth).toBe(0);
    expect(studio().sprite.history.redoDepth).toBe(0);

    // The ledger keeps exactly the entry the answered call wrote; the local decode failure changes nothing.
    const ledger = await studio().read.ledger(useSprite.getState().projectId);
    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toMatchObject({ operation: 'repair', ok: true, httpStatus: 200, chargedCostUsd: 0.0555 });
  }, 60_000);

  it('supports deterministic local cell edits and exact Undo/Redo through the Repair UI without touching Google', async () => {
    const { googleCalls } = stubFetch();
    const user = await openRepairWithSampleStrip();

    await user.click(screen.getByTestId('repair-cell-2'));
    await waitFor(() => expect(studio().sprite.repair.selectedCellIndex).toBe(2));

    const beforeStripHash = studio().sprite.strip.sources[0]!.hash;
    const beforeHashes = [...studio().sprite.slices.active!.frameHashes];

    await user.click(screen.getByTestId('repair-local-flip-h'));
    await waitFor(() => expect(studio().sprite.history.undoDepth).toBe(1));

    const editedHashes = [...studio().sprite.slices.active!.frameHashes];
    expect(editedHashes[2]).not.toBe(beforeHashes[2]);
    expect(editedHashes[0]).toBe(beforeHashes[0]);
    expect(editedHashes[1]).toBe(beforeHashes[1]);
    expect(editedHashes[3]).toBe(beforeHashes[3]);

    // Switch cell selection to 0, then click Undo and confirm selection + bytes restore.
    await user.click(screen.getByTestId('repair-cell-0'));
    await waitFor(() => expect(studio().sprite.repair.selectedCellIndex).toBe(0));

    await user.click(screen.getByTestId('repair-undo'));
    await waitFor(() => expect(studio().sprite.history.undoDepth).toBe(0));

    expect(studio().sprite.strip.sources[0]!.hash).toBe(beforeStripHash);
    expect(studio().sprite.slices.active!.frameHashes).toEqual(beforeHashes);
    expect(studio().sprite.repair.selectedCellIndex).toBe(2);
    expect(googleCalls).toHaveLength(0);
  });

  it('VAL-SPRITE-012: records anchor, strip, and repair attempts once each in persisted IndexedDB ledger with $0 on failure and no duplicates after reload', async () => {
    saveByokKey(SENTINEL);
    const { googleCalls } = stubFetch(async () => quota429Response());

    const user = userEvent.setup();
    const { unmount } = render(<App />);
    expect(await screen.findByTestId('page-sprites')).toBeInTheDocument();

    const projectId = useSprite.getState().projectId;

    // Sample selection adds zero ledger entries.
    await user.click(screen.getByTestId('anchor-sample'));
    await waitFor(() => expect(screen.getByTestId('anchor-preview')).toHaveAttribute('data-kind', 'candidate'), {
      timeout: 20_000,
    });
    await user.click(screen.getByTestId('anchor-approve'));
    expect(screen.getByTestId('cost-ledger')).toHaveAttribute('data-count', '0');

    // 1) Trigger one Anchor generation (429).
    await user.click(screen.getByTestId('anchor-generate'));
    await waitFor(() => expect(screen.getByTestId('anchor-error')).toBeInTheDocument(), { timeout: 10_000 });
    await waitFor(() => expect(screen.getByTestId('cost-ledger')).toHaveAttribute('data-project-count', '1'));

    // 2) Go to Strips, import a sample strip (0 entries added), then trigger one Strip generation (429).
    await user.click(within(screen.getByTestId('wizard-step-strips')).getByRole('button'));
    await user.click(screen.getByTestId('strip-sample-fox-strip-idle'));
    await waitFor(() => expect(screen.getByTestId('strip-slice')).toHaveAttribute('data-state', 'ready'), {
      timeout: 20_000,
    });
    expect(screen.getByTestId('cost-ledger')).toHaveAttribute('data-project-count', '1');

    await user.click(screen.getByTestId('strip-generate'));
    await waitFor(() => expect(screen.getByTestId('strip-error')).toBeInTheDocument(), { timeout: 10_000 });
    await waitFor(() => expect(screen.getByTestId('cost-ledger')).toHaveAttribute('data-project-count', '2'));

    // 3) Go to Repair, trigger one Masked Repair generation (429).
    await user.click(within(screen.getByTestId('wizard-step-repair')).getByRole('button'));
    await waitFor(() => expect(screen.getByTestId('repair-mask-panel')).toHaveAttribute('data-exact-rect', 'true'), {
      timeout: 20_000,
    });
    await user.click(screen.getByTestId('repair-generate'));
    await waitFor(() => expect(screen.getByTestId('repair-error')).toBeInTheDocument(), { timeout: 10_000 });
    await waitFor(() => expect(screen.getByTestId('cost-ledger')).toHaveAttribute('data-project-count', '3'));

    expect(googleCalls).toHaveLength(3);
    const preReloadEntries = await studio().read.ledger(projectId);
    expect(preReloadEntries).toHaveLength(3);
    expect(new Set(preReloadEntries.map((e) => e.operation))).toEqual(new Set(['anchor', 'strip', 'repair']));
    for (const entry of preReloadEntries) {
      expect(entry.model).toBe(GEMINI_MODEL);
      expect(entry.httpStatus).toBe(429);
      expect(entry.code).toBe('too_many_requests');
      expect(entry.chargedCostUsd).toBe(0);
      expect(entry.ok).toBe(false);
      expect(typeof entry.timestamp).toBe('number');
    }

    // Simulate a fresh page reload (unmount + reset in-memory stores while IndexedDB persists).
    unmount();
    resetStudio();
    registerShellAutomation();
    installLedgerStore();
    stubCanvas();
    window.location.hash = '#/sprites';

    render(<App />);
    expect(await screen.findByTestId('page-sprites')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('cost-ledger')).toHaveAttribute('data-all-count', '3'), {
      timeout: 10_000,
    });

    // Persisted ledger displays all 3 entries with zero duplicates and $0.0000 charged.
    expect(screen.getByTestId('cost-ledger')).toHaveAttribute('data-count', '3');
    expect(screen.getByTestId('cost-ledger-calls')).toHaveTextContent('3');
    expect(screen.getByTestId('cost-ledger-failed')).toHaveTextContent('3');
    expect(screen.getByTestId('cost-ledger-charged')).toHaveTextContent('$0.0000');

    const postReloadEntries = await studio().read.ledger();
    expect(postReloadEntries).toHaveLength(3);
    expect(postReloadEntries.map((e) => e.id)).toEqual(preReloadEntries.map((e) => e.id));
    expect(new Set(postReloadEntries.map((e) => e.operation))).toEqual(new Set(['anchor', 'strip', 'repair']));
  });
});
