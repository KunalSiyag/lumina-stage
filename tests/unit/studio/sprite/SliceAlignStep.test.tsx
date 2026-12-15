import 'fake-indexeddb/auto';
import fs from 'node:fs';
import path from 'node:path';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../../../src/studio/App';
import { registerShellAutomation } from '../../../../src/studio/shell';
import { useSprite } from '../../../../src/studio/sprite/spriteStore';
import { blank, fillRect, pngBytes } from '../../../fixtures/synthetic';
import { resetStudio } from '../helpers';
import { stubCanvas, stubFetch } from './wizardHelpers';

vi.mock('../../../../src/shared/pipeline/workers', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../../../src/shared/pipeline/workers')>();
  const { inProcessPipelineClient: client } = await import('../../../fixtures/pipeline-worker');
  return { ...original, createPipelineClient: () => client() };
});

const UPLOADS = path.resolve(__dirname, '../../../fixtures/upload');

type Studio = Record<string, unknown>;
type SpriteView = ReturnType<typeof import('../../../../src/studio/sprite/snapshots').spriteSnapshot>;
const studio = () => (window as unknown as { __studio: Studio }).__studio;
const sprite = () => studio().sprite as SpriteView;

function uploadFile(name: string): File {
  return new File([new Uint8Array(fs.readFileSync(path.join(UPLOADS, name)))], name, { type: 'image/png' });
}

async function approveUploadedAnchor() {
  const input = screen.getByTestId('anchor-upload');
  await userEvent.upload(input, uploadFile('anchor-figure.png'));
  await waitFor(() => expect(screen.getByTestId('anchor-preview')).toHaveAttribute('data-kind', 'candidate'), { timeout: 20_000 });
  await userEvent.click(screen.getByTestId('anchor-approve'));
  expect(screen.getByTestId('anchor-preview')).toHaveAttribute('data-kind', 'approved');
}

async function openStep(step: 'strips' | 'slice') {
  await userEvent.click(within(screen.getByTestId(`wizard-step-${step}`)).getByRole('button'));
  await screen.findByTestId(`step-${step}`);
}

async function waitForStripReady() {
  await waitFor(() => expect(screen.getByTestId('strip-slice')).toHaveAttribute('data-state', 'ready'), { timeout: 25_000 });
}

function setNumber(testId: string, value: number) {
  const el = screen.getByTestId(testId);
  fireEvent.change(el, { target: { value: String(value) } });
  fireEvent.blur(el);
}

function stubSvgRect(svg: Element, width = 1024, height = 256) {
  Object.defineProperty(svg, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({ left: 0, top: 0, width, height, right: width, bottom: height, x: 0, y: 0, toJSON: () => ({}) }),
  });
}

beforeEach(() => {
  resetStudio();
  registerShellAutomation();
  stubCanvas();
  window.location.hash = '#/sprites';
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('slice and align gate', () => {
  it('blocks slice and align until an anchor is approved and offers a button back', async () => {
    stubFetch();
    render(<App />);
    await screen.findByTestId('page-sprites');
    await openStep('slice');
    expect(screen.getByTestId('slice-need-anchor')).toBeInTheDocument();
    await userEvent.click(screen.getByTestId('slice-back-to-anchor'));
    expect(await screen.findByTestId('step-anchor')).toBeInTheDocument();
  });
});

describe('VAL-SPRITE-006: manual box editor recovers an unslicable strip', () => {
  it('opens from the mismatch banner, supports add/numeric/move/resize/delete/reorder/apply and preserves exact boxes and order', async () => {
    const { googleCalls } = stubFetch();
    render(<App />);
    await screen.findByTestId('page-sprites');
    await approveUploadedAnchor();
    await openStep('strips');

    // Upload the committed touching-figures fixture (1024x256, 4 figures where 2 and 3 touch).
    await userEvent.upload(screen.getByTestId('strip-upload'), uploadFile('strip-touching.png'));
    await waitForStripReady();

    expect(screen.getByTestId('strip-mismatch')).toBeInTheDocument();
    expect(sprite().slices.active).toMatchObject({ status: 'mismatch', found: 3, requested: 4, mode: 'auto' });

    // Jump into the manual box editor directly from the mismatch banner.
    await userEvent.click(screen.getByTestId('strip-open-editor'));
    await screen.findByTestId('step-slice');
    await waitFor(() => expect(screen.getByTestId('editor-box-list')).toHaveAttribute('data-count', '3'));

    // Test interactive SVG drag move and handle resize on box 0, plus draw-mode creation.
    const svg = screen.getByTestId('editor-overlay');
    stubSvgRect(svg, 1024, 256);
    const beforeMove = sprite().slices.editor.draftBoxes[0]!;
    fireEvent.pointerDown(screen.getByTestId('editor-box-0'), { clientX: beforeMove.x + 10, clientY: beforeMove.y + 10, pointerId: 1 });
    fireEvent.pointerMove(svg, { clientX: beforeMove.x + 25, clientY: beforeMove.y + 15, pointerId: 1 });
    fireEvent.pointerUp(svg, { clientX: beforeMove.x + 25, clientY: beforeMove.y + 15, pointerId: 1 });
    expect(sprite().slices.editor.draftBoxes[0]!.x).toBe(beforeMove.x + 15);

    const beforeResize = sprite().slices.editor.draftBoxes[0]!;
    fireEvent.pointerDown(screen.getByTestId('editor-handle-se'), {
      clientX: beforeResize.x + beforeResize.w,
      clientY: beforeResize.y + beforeResize.h,
      pointerId: 2,
    });
    fireEvent.pointerMove(svg, {
      clientX: beforeResize.x + beforeResize.w + 20,
      clientY: beforeResize.y + beforeResize.h - 10,
      pointerId: 2,
    });
    fireEvent.pointerUp(svg, {
      clientX: beforeResize.x + beforeResize.w + 20,
      clientY: beforeResize.y + beforeResize.h - 10,
      pointerId: 2,
    });
    expect(sprite().slices.editor.draftBoxes[0]!.w).toBe(beforeResize.w + 20);

    // Draw a new box in draw mode, then delete it, then add a 4th box with the toolbar button.
    await userEvent.click(screen.getByTestId('editor-tool-draw'));
    fireEvent.pointerDown(svg, { clientX: 700, clientY: 20, pointerId: 3 });
    fireEvent.pointerMove(svg, { clientX: 820, clientY: 180, pointerId: 3 });
    fireEvent.pointerUp(svg, { clientX: 820, clientY: 180, pointerId: 3 });
    expect(sprite().slices.editor.draftBoxes).toHaveLength(4);
    await userEvent.click(screen.getByTestId('editor-box-3-delete'));
    expect(sprite().slices.editor.draftBoxes).toHaveLength(3);

    await userEvent.click(screen.getByTestId('editor-add-box'));
    expect(sprite().slices.editor.draftBoxes).toHaveLength(4);

    // Edit all four boxes numerically to the exact recovery cuts for strip-touching.png (0, 254, 430, 640, 1024).
    const cuts = [
      { x: 0, y: 0, w: 254, h: 256 },
      { x: 254, y: 0, w: 176, h: 256 },
      { x: 430, y: 0, w: 210, h: 256 },
      { x: 640, y: 0, w: 384, h: 256 },
    ];
    cuts.forEach((box, index) => {
      setNumber(`editor-box-${index}-x`, box.x);
      setNumber(`editor-box-${index}-y`, box.y);
      setNumber(`editor-box-${index}-w`, box.w);
      setNumber(`editor-box-${index}-h`, box.h);
    });

    // Apply the manual boxes and verify exact verbatim extraction and count recovery.
    await userEvent.click(screen.getByTestId('editor-apply'));
    await waitFor(() => expect(sprite().slices.active?.mode).toBe('manual'), { timeout: 20_000 });
    expect(sprite().slices.active).toMatchObject({
      mode: 'manual',
      status: 'match',
      found: 4,
      requested: 4,
      boxes: cuts,
      manualBoxes: cuts,
    });
    expect(screen.getByTestId('editor-frames')).toHaveAttribute('data-count', '4');
    const originalHashes = [...sprite().slices.active!.frameHashes];
    expect(new Set(originalHashes).size).toBe(4);

    // Reorder box 2 up ahead of box 1, apply, and verify non-left-to-right order is kept verbatim.
    await userEvent.click(screen.getByTestId('editor-box-1-up'));
    await userEvent.click(screen.getByTestId('editor-apply'));
    await waitFor(() => expect(sprite().slices.active!.boxes[0]).toEqual(cuts[1]), { timeout: 20_000 });
    expect(sprite().slices.active!.boxes).toEqual([cuts[1], cuts[0], cuts[2], cuts[3]]);
    expect(sprite().slices.active!.frameHashes).toEqual([originalHashes[1], originalHashes[0], originalHashes[2], originalHashes[3]]);

    // Reset to automatic restores the original 3-box automatic slice cleanly.
    await userEvent.click(screen.getByTestId('editor-reset-auto'));
    await waitFor(() => expect(sprite().slices.active?.mode).toBe('auto'), { timeout: 20_000 });
    expect(sprite().slices.active).toMatchObject({ mode: 'auto', status: 'mismatch', found: 3, requested: 4 });

    // Confirm zero requests to Google were made during the entire manual recovery flow.
    expect(googleCalls).toHaveLength(0);
  }, 40_000);
});

describe('alignment worker, settings, and multi-clip / single-frame shared cell consistency', () => {
  it('aligns multi-frame and single-frame clips on one consistent multiple-of-16 cell and reacts to alignment settings', async () => {
    stubFetch();
    render(<App />);
    await screen.findByTestId('page-sprites');
    await approveUploadedAnchor();
    await openStep('strips');

    // Import strip-uneven-4.png (4 figures at uneven positions) and the bundled fox-strip-walk sample.
    await userEvent.upload(screen.getByTestId('strip-upload'), uploadFile('strip-uneven-4.png'));
    await waitForStripReady();
    await userEvent.click(screen.getByTestId('strip-sample-fox-strip-walk'));
    await waitFor(() => expect(sprite().strip.sources).toHaveLength(2), { timeout: 25_000 });
    await waitForStripReady();

    // Open Slice and align.
    await openStep('slice');
    await waitFor(() => expect(screen.getByTestId('editor-box-list')).toHaveAttribute('data-count', '4'));

    // 1. Add a 4-frame clip ("walk") from the active fox-strip-walk strip.
    const nameInput = screen.getByTestId('clip-new-name');
    await userEvent.clear(nameInput);
    await userEvent.type(nameInput, 'walk');
    await userEvent.click(screen.getByTestId('clip-create'));
    await waitFor(() => expect(sprite().clips).toHaveLength(1), { timeout: 25_000 });

    // 2. Add a single-frame clip ("jump") copied from frame #2 of the strip.
    await userEvent.click(screen.getByTestId('clip-source-strip-frame'));
    fireEvent.change(screen.getByTestId('clip-single-frame-index'), { target: { value: '1' } });
    await userEvent.clear(screen.getByTestId('clip-new-name'));
    await userEvent.type(screen.getByTestId('clip-new-name'), 'jump');
    await userEvent.click(screen.getByTestId('clip-create'));
    await waitFor(() => expect(sprite().clips).toHaveLength(2), { timeout: 25_000 });

    // 3. Add a single-frame clip ("idle-pose") from the approved anchor.
    await userEvent.click(screen.getByTestId('clip-source-single-image'));
    await userEvent.clear(screen.getByTestId('clip-new-name'));
    await userEvent.type(screen.getByTestId('clip-new-name'), 'idle-pose');
    await userEvent.click(screen.getByTestId('clip-create-from-anchor'));
    await waitFor(() => expect(sprite().clips).toHaveLength(3), { timeout: 25_000 });

    // 4. Switch source strip to strip-uneven-4.png and add a second multi-frame clip ("uneven").
    const unevenStrip = sprite().strip.sources.find((s) => s.label === 'strip-uneven-4.png')!;
    await userEvent.click(screen.getByTestId(`editor-strip-pick-${unevenStrip.assetId}`));
    await userEvent.click(screen.getByTestId('clip-source-strip'));
    await userEvent.clear(screen.getByTestId('clip-new-name'));
    await userEvent.type(screen.getByTestId('clip-new-name'), 'uneven');
    await userEvent.click(screen.getByTestId('clip-create'));
    await waitFor(() => expect(sprite().clips).toHaveLength(4), { timeout: 25_000 });

    // Every single clip (both 4-frame and 1-frame) must share ONE exact multiple-of-16 cell size.
    const snap = sprite();
    expect(snap.align.cell).not.toBeNull();
    expect(snap.align.cell!.w % 16).toBe(0);
    expect(snap.align.cell!.h % 16).toBe(0);
    expect(snap.align.consistentCell).toBe(true);
    expect(snap.align.pivot).toEqual({ x: 0.5, y: 1 });
    expect(snap.clips.map((c) => [c.name, c.frameCount, c.singleFrame])).toEqual([
      ['walk', 4, false],
      ['jump', 1, true],
      ['idle-pose', 1, true],
      ['uneven', 4, false],
    ]);
    for (const clip of useSprite.getState().clips) {
      for (const frame of clip.frames) {
        expect({ w: frame.width, h: frame.height }).toEqual(snap.align.cell);
      }
    }
    expect(JSON.stringify(snap)).not.toMatch(/"data":/);

    // Changing alignment settings (horizontal mode + scale reference + padding + baseline offset) re-runs the real alignment worker.
    await userEvent.click(screen.getByTestId('align-horizontal-alpha-centroid'));
    await waitFor(() => expect(sprite().align).toMatchObject({ horizontal: 'alpha-centroid', busy: false }), { timeout: 25_000 });

    await userEvent.click(screen.getByTestId('align-scale-max'));
    await waitFor(() => expect(sprite().align).toMatchObject({ scaleReference: 'max', busy: false }), { timeout: 25_000 });
    const cellBeforePadding = sprite().align.cell!;

    setNumber('align-padding', 32);
    await waitFor(() => expect(sprite().align).toMatchObject({ padding: 32, busy: false }), { timeout: 25_000 });
    expect(sprite().align.cell!.w).toBeGreaterThan(cellBeforePadding.w);
    expect(sprite().align.cell!.h).toBeGreaterThan(cellBeforePadding.h);
    expect(sprite().align.consistentCell).toBe(true);

    setNumber('align-baseline', 8);
    await waitFor(() => expect(sprite().align).toMatchObject({ baselineOffset: 8, busy: false }), { timeout: 25_000 });
    expect(sprite().align.consistentCell).toBe(true);

    // Rename clip (reject duplicate, accept unique) and reorder clips.
    const walkClip = sprite().clips.find((c) => c.name === 'walk')!;
    await userEvent.click(screen.getByTestId(`clip-select-${walkClip.id}`));
    await userEvent.clear(screen.getByTestId('clip-edit-name'));
    await userEvent.type(screen.getByTestId('clip-edit-name'), 'jump');
    await userEvent.click(screen.getByTestId('clip-edit-name-apply'));
    expect(screen.getByTestId('clip-edit-name-error')).toBeInTheDocument();

    await userEvent.clear(screen.getByTestId('clip-edit-name'));
    await userEvent.type(screen.getByTestId('clip-edit-name'), 'stride');
    await userEvent.click(screen.getByTestId('clip-edit-name-apply'));
    expect(sprite().clips[0]!.name).toBe('stride');

    // Move "jump" up to position 0, then delete "idle-pose" and confirm remaining clips stay aligned on one cell.
    const jumpClip = sprite().clips.find((c) => c.name === 'jump')!;
    await userEvent.click(screen.getByTestId(`clip-up-${jumpClip.id}`));
    expect(sprite().clips.map((c) => c.name)).toEqual(['jump', 'stride', 'idle-pose', 'uneven']);

    // Upload a single-frame PNG image clip and confirm it shares the exact same aligned cell.
    await userEvent.click(screen.getByTestId('clip-source-single-image'));
    await userEvent.clear(screen.getByTestId('clip-new-name'));
    await userEvent.type(screen.getByTestId('clip-new-name'), 'hero-still');
    await userEvent.upload(screen.getByTestId('clip-upload-single'), uploadFile('anchor-figure.png'));
    await waitFor(() => expect(sprite().clips).toHaveLength(5), { timeout: 25_000 });
    expect(sprite().align.consistentCell).toBe(true);
    expect(sprite().clips.find((c) => c.name === 'hero-still')).toMatchObject({ frameCount: 1, singleFrame: true });

    // Edit an existing clip's boxes directly ("Edit boxes"), reverse first two boxes, apply, and verify clip updates cleanly.
    const unevenClip = sprite().clips.find((c) => c.name === 'uneven')!;
    await userEvent.click(screen.getByTestId(`clip-edit-boxes-${unevenClip.id}`));
    await waitFor(() => expect(sprite().slices.editor.targetKind).toBe('clip'));
    const origClipBoxes = [...sprite().slices.editor.draftBoxes];
    await userEvent.click(screen.getByTestId('editor-box-1-up'));
    await userEvent.click(screen.getByTestId('editor-apply'));
    await waitFor(() => expect(sprite().clips.find((c) => c.id === unevenClip.id)!.manualBoxes).not.toBeNull(), { timeout: 25_000 });
    expect(sprite().clips.find((c) => c.id === unevenClip.id)!.effectiveBoxes[0]).toEqual(origClipBoxes[1]);
    expect(sprite().align.consistentCell).toBe(true);

    // Delete "idle-pose" and confirm remaining clips stay aligned on one cell.
    const poseClip = sprite().clips.find((c) => c.name === 'idle-pose')!;
    await userEvent.click(screen.getByTestId(`clip-delete-${poseClip.id}`));
    await waitFor(() => expect(sprite().clips).toHaveLength(4), { timeout: 25_000 });
    expect(sprite().align.consistentCell).toBe(true);

    // Starting over resets clips, alignment, and editor state cleanly.
    await userEvent.click(screen.getByTestId('sprite-reset'));
    expect(sprite().clips).toEqual([]);
    expect(sprite().align.cell).toBeNull();
    expect(sprite().slices.editor.draftBoxes).toEqual([]);
  }, 60_000);
});

describe('letterboxed BoxCanvas coordinates and Apply crops on square/tall strips', () => {
  it('maps draw, move and resize pointers through the contained 46vh image rect and crops the shown pixels after Apply', async () => {
    stubFetch();
    render(<App />);
    await screen.findByTestId('page-sprites');
    await approveUploadedAnchor();
    await openStep('strips');

    // 512x512 square strip with two distinct colored blocks:
    // top-left red block [20..220, 20..220], bottom-right blue block [290..490, 290..490]
    const square = blank(512, 512);
    fillRect(square, 20, 20, 200, 200, [235, 40, 40, 255]);
    fillRect(square, 290, 290, 200, 200, [40, 90, 235, 255]);
    const squareFile = new File([new Uint8Array(pngBytes(square))], 'square-512x512.png', { type: 'image/png' });

    await userEvent.upload(screen.getByTestId('strip-upload'), squareFile);
    await waitForStripReady();
    await userEvent.click(screen.getByTestId('strip-to-slice'));
    await screen.findByTestId('step-slice');

    const svg = screen.getByTestId('editor-overlay');
    expect(svg).toHaveAttribute('viewBox', '0 0 512 512');
    expect(svg).toHaveAttribute('preserveAspectRatio', 'xMidYMid meet');

    // Simulate a horizontally letterboxed 800x256 overlay (height-limited by 46vh).
    // With object-fit: contain / xMidYMid meet, the 512x512 pixels occupy x in [272, 528], y in [0, 256] (scale = 0.5).
    stubSvgRect(svg, 800, 256);

    // Clear existing auto boxes so we test a fresh pointer draw + move + resize over the contained pixels.
    while (sprite().slices.editor.draftBoxes.length > 0) {
      await userEvent.click(screen.getByTestId('editor-box-0-delete'));
    }
    expect(sprite().slices.editor.draftBoxes).toHaveLength(0);

    // Draw over image pixels [20, 20] -> [220, 220] (the red block):
    // In contained screen coordinates: x = 272 + 20*0.5 = 282 .. 272 + 220*0.5 = 382; y = 20*0.5 = 10 .. 220*0.5 = 110.
    await userEvent.click(screen.getByTestId('editor-tool-draw'));
    fireEvent.pointerDown(svg, { button: 0, pointerId: 10, clientX: 282, clientY: 10 });
    fireEvent.pointerMove(svg, { button: 0, pointerId: 10, clientX: 382, clientY: 110 });
    fireEvent.pointerUp(svg, { button: 0, pointerId: 10, clientX: 382, clientY: 110 });
    expect(sprite().slices.editor.draftBoxes).toEqual([{ x: 20, y: 20, w: 200, h: 200 }]);

    // Move right by +10 screen px (= +20 image px at 0.5 contained scale, NOT +6.4 px at 800/512 stretched scale).
    await userEvent.click(screen.getByTestId('editor-tool-select'));
    const box0 = screen.getByTestId('editor-box-0');
    fireEvent.pointerDown(box0, { button: 0, pointerId: 11, clientX: 332, clientY: 60 });
    fireEvent.pointerMove(svg, { button: 0, pointerId: 11, clientX: 342, clientY: 60 });
    fireEvent.pointerUp(svg, { button: 0, pointerId: 11, clientX: 342, clientY: 60 });
    expect(sprite().slices.editor.draftBoxes[0]).toEqual({ x: 40, y: 20, w: 200, h: 200 });

    // Resize west handle left by -10 screen px (= -20 image px -> x=20, w=220) and east handle left by -10 screen px (= -20 image px -> w=200).
    const west = screen.getByTestId('editor-handle-w');
    fireEvent.pointerDown(west, { button: 0, pointerId: 12, clientX: 292, clientY: 60 });
    fireEvent.pointerMove(svg, { button: 0, pointerId: 12, clientX: 282, clientY: 60 });
    fireEvent.pointerUp(svg, { button: 0, pointerId: 12, clientX: 282, clientY: 60 });
    expect(sprite().slices.editor.draftBoxes[0]).toEqual({ x: 20, y: 20, w: 220, h: 200 });

    const east = screen.getByTestId('editor-handle-e');
    fireEvent.pointerDown(east, { button: 0, pointerId: 13, clientX: 392, clientY: 60 });
    fireEvent.pointerMove(svg, { button: 0, pointerId: 13, clientX: 382, clientY: 60 });
    fireEvent.pointerUp(svg, { button: 0, pointerId: 13, clientX: 382, clientY: 60 });
    expect(sprite().slices.editor.draftBoxes[0]).toEqual({ x: 20, y: 20, w: 200, h: 200 });

    // Apply and verify the extracted crop matches the exact 200x200 red block.
    await userEvent.click(screen.getByTestId('editor-apply'));
    await waitFor(() => expect(sprite().slices.editor.dirty).toBe(false), { timeout: 25_000 });
    expect(sprite().slices.active!.boxes).toEqual([{ x: 20, y: 20, w: 200, h: 200 }]);
    const activeStripId = sprite().strip.activeId!;
    const { useStripFlow } = await import('../../../../src/studio/sprite/stripFlow');
    const cropped = useStripFlow.getState().slices[activeStripId]!.frames[0]!;
    expect({ width: cropped.width, height: cropped.height }).toEqual({ width: 200, height: 200 });
    // Center pixel of the cropped frame must be the red block [235, 40, 40, 255].
    const centerIdx = (100 * cropped.width + 100) * 4;
    expect(Array.from(cropped.data.slice(centerIdx, centerIdx + 4))).toEqual([235, 40, 40, 255]);
  }, 45_000);
});
