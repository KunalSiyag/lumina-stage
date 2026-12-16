import { GeminiError, generate, getGeminiState } from '../../shared/gemini';
import { rgbaHash } from '../../shared/image/hash';
import { pngHeaderSize } from '../../shared/image/decode';
import { cloneImage, type Box, type RgbaImage } from '../../shared/image/rgba';
import type { AlignSettings } from '../../shared/pipeline/align';
import type { LocalCellEditOp } from '../../shared/pipeline/repair';
import { resolveBoxes } from '../../shared/pipeline/slice';
import { newAssetId } from '../../shared/store/ids';
import type { AlignmentSettings } from '../../shared/store/types';
import { useAnchorFlow } from './anchorFlow';
import { cloneBoxes } from './boxOps';
import {
  asGeminiError,
  attemptFrom,
  failureFrom,
  localFailure,
  messageOf,
  type GenerationAttempt,
  type GenerationFailure,
} from './failure';
import { useLedgerStore } from './ledgerStore';
import { bytesFromBase64, decodeBytes, pipelineClient } from './pipeline';
import { useRepairFlow, type ReturnedRepair } from './repairFlow';
import {
  cloneEditorClip,
  cloneRepairSnapshot,
  cloneSliceState,
  useRepairHistory,
  type RepairCommandOrigin,
  type RepairHistoryEntry,
  type RepairSnapshot,
} from './repairHistory';
import { assembleRepairRequest, previewCellMask } from './repairRequest';
import { useSprite } from './spriteStore';
import { useStripFlow, type SliceState } from './stripFlow';
import { ensureSlice, sliceView } from './stripSlicing';
import type { EditorClip } from './types';

function sameBox(a: Box, b: Box): boolean {
  return a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;
}

function newHistoryId(): string {
  return typeof globalThis.crypto?.randomUUID === 'function'
    ? globalThis.crypto.randomUUID()
    : `hist-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function alignSettingsOf(alignment: AlignmentSettings): AlignSettings {
  return {
    horizontal: alignment.horizontal,
    scaleReference: alignment.scaleReference,
    padding: alignment.padding,
    baselineOffset: alignment.baselineOffset,
  };
}

/** Ensures the selected strip is sliced and returns the validated strip, slice view, and selected cell box. */
async function resolveRepairTarget(stripAssetId: string, cellIndex: number): Promise<{
  strip: ReturnType<typeof useSprite.getState>['strips'][number];
  slice: SliceState;
  boxes: Box[];
  box: Box;
}> {
  const sprite = useSprite.getState();
  const strip = sprite.strips.find((entry) => entry.assetId === stripAssetId);
  if (!strip) throw new Error('Select a strip in the project first.');
  await ensureSlice(stripAssetId);
  const rawSlice = useStripFlow.getState().slices[stripAssetId];
  const view = sliceView(stripAssetId);
  if (!rawSlice || rawSlice.state !== 'ready' || !view?.result) {
    throw new Error('Wait for the strip to finish slicing before editing a cell.');
  }
  const boxes = view.result.boxes;
  if (!Number.isInteger(cellIndex) || cellIndex < 0 || cellIndex >= boxes.length) {
    throw new RangeError(`Cell index ${cellIndex} is out of range (0..${boxes.length - 1}).`);
  }
  return { strip, slice: rawSlice, boxes, box: boxes[cellIndex]! };
}

function captureSnapshot(stripAssetId: string, cellIndex: number, box: Box): RepairSnapshot {
  const sprite = useSprite.getState();
  const strip = sprite.strips.find((entry) => entry.assetId === stripAssetId);
  if (!strip) throw new Error(`Strip "${stripAssetId}" is not in the project.`);
  const rawSlice = useStripFlow.getState().slices[stripAssetId] ?? null;
  return {
    stripAssetId,
    selectedStripId: stripAssetId,
    selectedCellIndex: cellIndex,
    selectedBox: { ...box },
    stripImage: cloneImage(strip.image),
    stripHash: strip.hash,
    slice: cloneSliceState(rawSlice),
    clips: sprite.clips.map(cloneEditorClip),
    alignment: structuredClone(sprite.alignment),
    preview: { ...sprite.preview },
    saved: sprite.saved,
  };
}

function applySnapshot(snapshot: RepairSnapshot): void {
  const restored = cloneRepairSnapshot(snapshot);
  useSprite.getState().applyRepairState({
    stripAssetId: restored.stripAssetId,
    stripImage: restored.stripImage,
    stripHash: restored.stripHash,
    clips: restored.clips,
    alignment: restored.alignment,
    preview: restored.preview,
    saved: restored.saved,
  });
  if (restored.slice) {
    useStripFlow.setState((state) => ({
      slices: { ...state.slices, [restored.stripAssetId]: restored.slice! },
    }));
  }
  useRepairFlow.setState({
    selectedStripId: restored.selectedStripId,
    selectedCellIndex: restored.selectedCellIndex,
    localError: null,
  });
  if (restored.selectedStripId !== null) {
    void previewCellMask(restored.selectedStripId, restored.selectedCellIndex);
  }
}

/**
 * Updates only the aligned frame(s) matching `editedBox` inside clips cut from `stripAssetId`.
 * When the edited frame still fits inside the project's shared cell, every other frame in every clip
 * remains 100% byte-identical. Only if the edited figure overflows the shared cell does it grow via `alignClips`.
 */
async function updateLinkedClips(
  stripAssetId: string,
  editedBox: Box,
  nextCellFrame: RgbaImage,
  nextStripImage: RgbaImage,
): Promise<{ clips: EditorClip[]; alignment: AlignmentSettings }> {
  const sprite = useSprite.getState();
  const alignment = structuredClone(sprite.alignment);
  const clips = sprite.clips.map(cloneEditorClip);
  const cell = alignment.cell;
  if (!cell || clips.length === 0) return { clips, alignment };

  const client = pipelineClient();
  const settings = alignSettingsOf(alignment);
  let needsFullRealign = false;

  for (let c = 0; c < clips.length; c += 1) {
    const clip = clips[c]!;
    if (clip.stripAssetId !== stripAssetId) continue;
    const effective = resolveBoxes(clip.boxes, clip.manualBoxes);
    const matchedIndices: number[] = [];
    for (let i = 0; i < effective.length; i += 1) {
      if (sameBox(effective[i]!, editedBox)) matchedIndices.push(i);
    }
    if (matchedIndices.length === 0) continue;

    const scale = clip.scale && clip.scale > 0 ? clip.scale : 1;
    const aligned = await client.call('alignSingleFrame', {
      frame: nextCellFrame,
      scale,
      cell,
      settings,
    });

    if (!aligned.fits) {
      needsFullRealign = true;
    }

    const nextSourceFrames = clip.sourceFrames ? clip.sourceFrames.map(cloneImage) : undefined;
    const nextFootYs = clip.footYs ? [...clip.footYs] : undefined;
    const nextOutputHeights = clip.outputHeights ? [...clip.outputHeights] : undefined;

    for (const frameIndex of matchedIndices) {
      if (frameIndex < clip.frames.length) {
        clip.frames[frameIndex] = cloneImage(aligned.frame.image);
        clip.frameHashes[frameIndex] = aligned.hash;
      }
      if (nextSourceFrames && frameIndex < nextSourceFrames.length) {
        nextSourceFrames[frameIndex] = cloneImage(nextCellFrame);
      }
      if (nextFootYs && frameIndex < nextFootYs.length) {
        nextFootYs[frameIndex] = aligned.frame.footY;
      }
      if (nextOutputHeights && frameIndex < nextOutputHeights.length) {
        nextOutputHeights[frameIndex] = aligned.frame.outputHeight;
      }
    }
    clip.sourceFrames = nextSourceFrames;
    clip.footYs = nextFootYs;
    clip.outputHeights = nextOutputHeights;
  }

  if (needsFullRealign && sprite.anchor) {
    const anchorHeight = sprite.anchor.stats.bounds?.h ?? sprite.anchor.image.height;
    const sourceLists = await Promise.all(
      clips.map(async (clip) => {
        if (clip.sourceFrames && clip.sourceFrames.length > 0) return clip.sourceFrames;
        // Read the freshly patched strip when realigning the edited strip; store state is not committed until after this call.
        const clipStripImage =
          clip.stripAssetId === stripAssetId
            ? nextStripImage
            : clip.stripAssetId
              ? sprite.strips.find((s) => s.assetId === clip.stripAssetId)?.image
              : undefined;
        if (clipStripImage) {
          const boxes = resolveBoxes(clip.boxes, clip.manualBoxes);
          if (boxes.length > 0) return client.call('extractFrames', { image: clipStripImage, boxes: cloneBoxes(boxes) });
        }
        return clip.frames.map(cloneImage);
      }),
    );
    const alignedList = await client.call('alignClips', {
      clips: sourceLists,
      options: { anchorHeight, settings, cell },
    });
    const updatedClips: EditorClip[] = await Promise.all(
      clips.map(async (clip, index) => {
        const res = alignedList[index]!;
        const frames = res.frames.map((frame) => frame.image);
        const frameHashes = await Promise.all(frames.map(rgbaHash));
        return {
          ...clip,
          frameAssetIds: frames.map((_f, idx) => clip.frameAssetIds[idx] ?? newAssetId()),
          frames,
          frameHashes,
          sourceFrames: sourceLists[index]!,
          scale: res.scale,
          referenceHeight: res.referenceHeight,
          footYs: res.frames.map((frame) => frame.footY),
          outputHeights: res.frames.map((frame) => frame.outputHeight),
          baselineY: res.baselineY,
        };
      }),
    );
    const first = alignedList[0]!;
    return {
      clips: updatedClips,
      alignment: {
        cell: { ...first.cell },
        pivot: { ...first.pivot },
        horizontal: first.settings.horizontal,
        scaleReference: first.settings.scaleReference,
        padding: first.settings.padding,
        baselineOffset: first.settings.baselineOffset,
      },
    };
  }

  return { clips, alignment };
}

interface CommitWorkerOutput {
  strip: RgbaImage;
  hash: string;
  cellFrame: RgbaImage;
  cellHash: string;
}

/**
 * Shared atomic commit for both local cell edits and successful remote repairs.
 * Replaces ONLY the selected cell's pixels on the strip and in sliced/aligned frames, pushes one
 * entry onto the shared undo history, and leaves everything else byte-identical.
 */
async function commitCellMutation(params: {
  stripAssetId: string;
  cellIndex: number;
  box: Box;
  slice: SliceState;
  workerOutput: CommitWorkerOutput;
  origin: RepairCommandOrigin;
  label: string;
}): Promise<RepairHistoryEntry> {
  const { stripAssetId, cellIndex, box, slice, workerOutput, origin, label } = params;
  const before = captureSnapshot(stripAssetId, cellIndex, box);
  const beforeCellHash = slice.frameHashes[cellIndex] ?? '';

  const nextSlice = cloneSliceState(slice)!;
  nextSlice.frames[cellIndex] = cloneImage(workerOutput.cellFrame);
  nextSlice.frameHashes[cellIndex] = workerOutput.cellHash;
  if (nextSlice.manualBoxes === null && cellIndex < nextSlice.autoFrames.length) {
    nextSlice.autoFrames[cellIndex] = cloneImage(workerOutput.cellFrame);
    nextSlice.autoFrameHashes[cellIndex] = workerOutput.cellHash;
  }

  const { clips: nextClips, alignment: nextAlignment } = await updateLinkedClips(
    stripAssetId,
    box,
    workerOutput.cellFrame,
    workerOutput.strip,
  );

  const after: RepairSnapshot = {
    stripAssetId,
    selectedStripId: stripAssetId,
    selectedCellIndex: cellIndex,
    selectedBox: { ...box },
    stripImage: cloneImage(workerOutput.strip),
    stripHash: workerOutput.hash,
    slice: nextSlice,
    clips: nextClips,
    alignment: nextAlignment,
    preview: { ...useSprite.getState().preview },
    saved: false,
  };

  const entry: RepairHistoryEntry = {
    id: newHistoryId(),
    origin,
    label,
    stripAssetId,
    cellIndex,
    cellBox: { ...box },
    at: Date.now(),
    beforeStripHash: before.stripHash,
    afterStripHash: after.stripHash,
    beforeCellHash,
    afterCellHash: workerOutput.cellHash,
    before,
    after,
  };

  applySnapshot(after);
  useRepairHistory.getState().push(entry);
  return entry;
}

/** Selects a strip in the Repair step, defaults to cell 0, and builds its binary mask preview. */
export async function selectRepairStrip(stripAssetId: string): Promise<void> {
  const strip = useSprite.getState().strips.find((entry) => entry.assetId === stripAssetId);
  if (!strip) return;
  useSprite.getState().selectStrip(stripAssetId);
  await ensureSlice(stripAssetId);
  const view = sliceView(stripAssetId);
  const nextCell = view?.result && view.result.boxes.length > 0 ? 0 : null;
  useRepairFlow.getState().setSelection(stripAssetId, nextCell);
  if (nextCell !== null) {
    await previewCellMask(stripAssetId, nextCell);
  } else {
    useRepairFlow.setState({ maskPreview: null });
  }
}

/** Selects exactly one cell on the active repair strip and updates the live hard binary mask preview. */
export async function selectRepairCell(stripAssetId: string, cellIndex: number): Promise<void> {
  const view = sliceView(stripAssetId);
  const count = view?.result?.boxes.length ?? 0;
  if (!Number.isInteger(cellIndex) || cellIndex < 0 || cellIndex >= count) return;
  useRepairFlow.getState().setSelection(stripAssetId, cellIndex);
  await previewCellMask(stripAssetId, cellIndex);
}

/**
 * Applies a deterministic local RGBA patch strictly inside the selected cell through the shared
 * repair history command (without any remote generation).
 */
export async function applyLocalCellPatch(
  stripAssetId: string,
  cellIndex: number,
  patch: RgbaImage,
  label?: string,
): Promise<RepairHistoryEntry | null> {
  const flow = useRepairFlow;
  if (flow.getState().busy !== null || flow.getState().generation.status === 'running') return null;
  flow.setState({ busy: 'local-edit', localError: null, notice: null });
  try {
    const { strip, slice, box } = await resolveRepairTarget(stripAssetId, cellIndex);
    const workerOutput = await pipelineClient().call('applyCellPatch', {
      strip: strip.image,
      patch,
      box,
      allowResize: false,
    });
    const entry = await commitCellMutation({
      stripAssetId,
      cellIndex,
      box,
      slice,
      workerOutput,
      origin: 'local',
      label: label ?? `Local patch · Cell #${cellIndex + 1}`,
    });
    flow.setState({ notice: `Applied "${entry.label}" strictly inside cell #${cellIndex + 1}.` });
    return entry;
  } catch (error) {
    flow.setState({ localError: messageOf(error) });
    return null;
  } finally {
    flow.setState({ busy: null });
  }
}

/** Applies a deterministic local cell tool (flip horizontal, pixel nudge, or clean faint alpha) strictly inside one cell. */
export async function applyLocalCellOperation(
  stripAssetId: string,
  cellIndex: number,
  op: LocalCellEditOp,
  label: string,
): Promise<RepairHistoryEntry | null> {
  const flow = useRepairFlow;
  if (flow.getState().busy !== null || flow.getState().generation.status === 'running') return null;
  flow.setState({ busy: 'local-edit', localError: null, notice: null });
  try {
    const { strip, slice, box } = await resolveRepairTarget(stripAssetId, cellIndex);
    const workerOutput = await pipelineClient().call('localCellEdit', {
      strip: strip.image,
      box,
      op,
    });
    const entry = await commitCellMutation({
      stripAssetId,
      cellIndex,
      box,
      slice,
      workerOutput,
      origin: 'local',
      label,
    });
    flow.setState({ notice: `Applied "${entry.label}" strictly inside cell #${cellIndex + 1}.` });
    return entry;
  } catch (error) {
    flow.setState({ localError: messageOf(error) });
    return null;
  } finally {
    flow.setState({ busy: null });
  }
}

/** Restores the exact pre-edit strip bytes, frame bytes, cell geometry, and selection from the shared undo history. */
export function undoRepair(): boolean {
  if (useRepairFlow.getState().busy !== null || useRepairFlow.getState().generation.status === 'running') return false;
  const entry = useRepairHistory.getState().popUndo();
  if (!entry) return false;
  applySnapshot(entry.before);
  useRepairFlow.setState({ notice: `Undid "${entry.label}". Exact pre-edit bytes and selection restored.` });
  return true;
}

/** Re-applies the last undone repair/local edit command. */
export function redoRepair(): boolean {
  if (useRepairFlow.getState().busy !== null || useRepairFlow.getState().generation.status === 'running') return false;
  const entry = useRepairHistory.getState().popRedo();
  if (!entry) return false;
  applySnapshot(entry.after);
  useRepairFlow.setState({ notice: `Redid "${entry.label}".` });
  return true;
}

/**
 * One user-pressed masked repair: builds a hard single-cell binary PNG mask in the worker, sends one real
 * repair request via the shared Gemini client (`base_image` + `mask` + transparent PNG output, no `Api-Revision`),
 * tagged with `projectId` for the persisted cost ledger.
 * On failure: leaves every strip byte, frame byte, box, selection, and undo history entry completely untouched.
 * On success (live paid key): commits edits strictly inside the selected cell via the shared undo history.
 */
export async function generateRepair(): Promise<void> {
  const flow = useRepairFlow;
  const { generation, busy, selectedStripId, selectedCellIndex, prompt, includeAnchor } = flow.getState();
  if (
    generation.status === 'running' ||
    busy !== null ||
    getGeminiState().inFlight ||
    useAnchorFlow.getState().generation.status === 'running' ||
    useStripFlow.getState().generation.status === 'running'
  ) {
    return;
  }

  const text = prompt.trim();
  if (text === '') {
    flow.setState({ promptNotice: 'Describe what should change inside the masked cell first. Nothing was sent.' });
    return;
  }

  const sprite = useSprite.getState();
  const stripId = selectedStripId ?? sprite.activeStripId ?? sprite.strips[0]?.assetId ?? null;
  if (!stripId) {
    flow.setState({ promptNotice: 'Import a strip before requesting a repair. Nothing was sent.' });
    return;
  }

  let target;
  try {
    target = await resolveRepairTarget(stripId, selectedCellIndex ?? 0);
  } catch (error) {
    flow.setState({ promptNotice: `${messageOf(error)} Nothing was sent.` });
    return;
  }

  const cellIndex = selectedCellIndex ?? 0;
  const { projectId, anchor } = useSprite.getState();

  flow.setState((state) => ({
    promptNotice: null,
    localError: null,
    notice: null,
    returned: null,
    generation: {
      ...state.generation,
      status: 'running',
      attempts: state.generation.attempts + 1,
      lastPrompt: text,
      startedAt: Date.now(),
      finishedAt: null,
      failure: null,
    },
  }));

  const finish = (patch: { status: 'succeeded' | 'failed'; failure: GenerationFailure | null }, attempt: GenerationAttempt) =>
    flow.setState((state) => ({
      generation: { ...state.generation, ...patch, finishedAt: Date.now(), log: [...state.generation.log, attempt] },
    }));

  let assembled;
  try {
    assembled = await assembleRepairRequest({
      prompt: text,
      strip: target.strip,
      cellIndex,
      box: target.box,
      anchor: includeAnchor && anchor ? { image: anchor.image, hash: anchor.hash } : null,
    });
  } catch (error) {
    const failure = localFailure(`The repair mask or request could not be prepared in this browser, so nothing was sent: ${messageOf(error)}`);
    finish({ status: 'failed', failure }, attemptFrom('repair', failure));
    return;
  }

  flow.setState({
    lastRequest: assembled.summary,
    maskPreview: {
      stripAssetId: target.strip.assetId,
      stripHash: target.strip.hash,
      cellIndex,
      box: { ...target.box },
      image: assembled.mask,
      hash: assembled.maskHash,
      inspection: assembled.maskInspection,
    },
  });

  try {
    const result = await generate(assembled.request, { projectId });
    const first = result.images[0];
    if (!first) throw new GeminiError('no_image', 'Google answered without an image.', { code: 'no_image' });
    const png = bytesFromBase64(first.data);
    const returned = (width: number, height: number): ReturnedRepair => ({
      width,
      height,
      mimeType: first.mimeType,
      bytes: png,
    });
    let decoded;
    try {
      // A copy goes to the worker, whose transfer detaches the buffer it receives; the paid
      // bytes must survive here so they can still be offered for download when decoding fails.
      decoded = await decodeBytes(png.slice(), 'a repaired strip');
    } catch (cause) {
      // The bytes were paid for the moment Google answered 200, so they must stay downloadable
      // even when this browser cannot decode them; the header size is the dimension they declare.
      const header = pngHeaderSize(png);
      const failure = failureFrom(
        new GeminiError(
          'no_image',
          `Google returned an image this browser could not read: ${messageOf(cause)} Nothing was committed; you can download what came back.`,
          { code: 'no_image', cause },
        ),
      );
      finish({ status: 'failed', failure }, attemptFrom('repair', failure));
      flow.setState({ returned: returned(header?.width ?? 0, header?.height ?? 0) });
      return;
    }

    const latestTarget = await resolveRepairTarget(target.strip.assetId, cellIndex);
    const workerOutput = await pipelineClient().call('applyCellPatch', {
      strip: latestTarget.strip.image,
      patch: decoded.image,
      box: latestTarget.box,
      allowResize: true,
    });
    const entry = await commitCellMutation({
      stripAssetId: latestTarget.strip.assetId,
      cellIndex,
      box: latestTarget.box,
      slice: latestTarget.slice,
      workerOutput,
      origin: 'repair',
      label: `Masked repair · Cell #${cellIndex + 1}`,
    });
    finish({ status: 'succeeded', failure: null }, attemptFrom('repair', null));
    flow.setState({ notice: `Committed "${entry.label}" strictly inside cell #${cellIndex + 1}.` });
  } catch (error) {
    const failure = failureFrom(asGeminiError(error));
    finish({ status: 'failed', failure }, attemptFrom('repair', failure));
  } finally {
    void useLedgerStore.getState().refresh();
  }
}
