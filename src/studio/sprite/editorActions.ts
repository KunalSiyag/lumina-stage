import { rgbaHash } from '../../shared/image/hash';
import { cloneImage, type Box, type RgbaImage } from '../../shared/image/rgba';
import type { AlignSettings } from '../../shared/pipeline/align';
import { resolveBoxes, validateBoxes } from '../../shared/pipeline/slice';
import { newAssetId, newClipId } from '../../shared/store/ids';
import type { AlignmentSettings } from '../../shared/store/types';
import { cloneBoxes, validateClipName } from './boxOps';
import { useEditorFlow, type EditorBusy } from './editorFlow';
import { messageOf } from './failure';
import { MAX_ANCHOR_BYTES, decodeBytes, pipelineClient } from './pipeline';
import { useSprite } from './spriteStore';
import { useStripFlow } from './stripFlow';
import { applyStripManualBoxes, ensureSlice, resetStripManualBoxes, sliceView } from './stripSlicing';
import type { EditorClip, StripSource } from './types';

const MAX_FPS = 60;

async function runWork<T>(work: EditorBusy, task: () => Promise<T>): Promise<T | null> {
  if (useEditorFlow.getState().busy !== null) return null;
  useEditorFlow.setState({ busy: work, error: null, notice: null });
  try {
    return await task();
  } catch (error) {
    useEditorFlow.setState({ error: messageOf(error) });
    return null;
  } finally {
    useEditorFlow.setState({ busy: null });
  }
}

function sameBox(a: Box, b: Box): boolean {
  return a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;
}

/**
 * Recovers the un-aligned source frames of a clip so changing alignment settings or adding another clip
 * always aligns from the original pixels instead of resampling already-aligned output.
 */
async function resolveSourceFrames(clip: EditorClip, strips: readonly StripSource[]): Promise<RgbaImage[]> {
  if (clip.sourceFrames && clip.sourceFrames.length > 0) return clip.sourceFrames;
  const strip = clip.stripAssetId ? strips.find((entry) => entry.assetId === clip.stripAssetId) : undefined;
  if (!strip) {
    if (clip.frames.length > 0) return clip.frames.map(cloneImage);
    throw new Error(`Clip "${clip.name}" has no frames to align.`);
  }
  const client = pipelineClient();
  if (clip.manualBoxes !== null) {
    return client.call('extractFrames', { image: strip.image, boxes: cloneBoxes(clip.manualBoxes) });
  }
  const slice = useStripFlow.getState().slices[strip.assetId];
  const autoResult = slice?.state === 'ready' && slice.result ? slice : null;
  const autoBoxes = autoResult?.result?.boxes ?? null;
  const autoFrames = autoResult?.autoFrames ?? null;

  if (autoBoxes && autoFrames && clip.boxes.length > 0) {
    const matched = clip.boxes.map((box) => autoBoxes.findIndex((candidate) => sameBox(candidate, box)));
    if (matched.every((index) => index >= 0 && autoFrames[index] !== undefined)) {
      return matched.map((index) => cloneImage(autoFrames[index]!));
    }
  }
  if (clip.boxes.length > 0) {
    const sliced = await client.call('sliceFrames', { image: strip.image, options: { requested: strip.requestedCount } });
    const matched = clip.boxes.map((box) => sliced.result.boxes.findIndex((candidate) => sameBox(candidate, box)));
    if (matched.every((index) => index >= 0 && sliced.frames[index] !== undefined)) {
      return matched.map((index) => cloneImage(sliced.frames[index]!));
    }
    return client.call('extractFrames', { image: strip.image, boxes: cloneBoxes(clip.boxes) });
  }
  if (clip.frames.length > 0) return clip.frames.map(cloneImage);
  throw new Error(`Clip "${clip.name}" has no boxes or frames to align.`);
}

function alignSettingsOf(alignment: AlignmentSettings): AlignSettings {
  return {
    horizontal: alignment.horizontal,
    scaleReference: alignment.scaleReference,
    padding: alignment.padding,
    baselineOffset: alignment.baselineOffset,
  };
}

/**
 * Aligns every clip in `clips` with ONE `alignClips` worker call so all clips share one exact multiple-of-16
 * cell size and bottom-centre pivot for preview and exports.
 */
async function alignAndCommit(
  clips: readonly EditorClip[],
  settings: AlignSettings,
  preferredActiveClipId?: string | null,
): Promise<boolean> {
  const sprite = useSprite.getState();
  const anchor = sprite.anchor;
  if (!anchor) throw new Error('Approve an anchor before aligning clips.');

  if (clips.length === 0) {
    const emptyAlignment: AlignmentSettings = {
      cell: null,
      pivot: { x: 0.5, y: 1 },
      horizontal: settings.horizontal,
      scaleReference: settings.scaleReference,
      padding: settings.padding,
      baselineOffset: settings.baselineOffset,
    };
    useSprite.getState().setClipsAndAlignment([], emptyAlignment, null);
    return true;
  }

  const anchorHeight = anchor.stats.bounds?.h ?? anchor.image.height;
  const sourceLists = await Promise.all(clips.map((clip) => resolveSourceFrames(clip, sprite.strips)));
  const alignedList = await pipelineClient().call('alignClips', {
    clips: sourceLists,
    options: { anchorHeight, settings },
  });

  const updatedClips: EditorClip[] = await Promise.all(
    clips.map(async (clip, index) => {
      const aligned = alignedList[index]!;
      const frames = aligned.frames.map((frame) => frame.image);
      const frameHashes = await Promise.all(frames.map(rgbaHash));
      return {
        ...clip,
        boxes: cloneBoxes(clip.boxes),
        manualBoxes: clip.manualBoxes ? cloneBoxes(clip.manualBoxes) : null,
        frameAssetIds: frames.map(() => newAssetId()),
        frames,
        frameHashes,
        sourceFrames: sourceLists[index]!,
        scale: aligned.scale,
        referenceHeight: aligned.referenceHeight,
        footYs: aligned.frames.map((frame) => frame.footY),
        outputHeights: aligned.frames.map((frame) => frame.outputHeight),
        baselineY: aligned.baselineY,
      };
    }),
  );

  const first = alignedList[0]!;
  const nextAlignment: AlignmentSettings = {
    cell: { ...first.cell },
    pivot: { ...first.pivot },
    horizontal: first.settings.horizontal,
    scaleReference: first.settings.scaleReference,
    padding: first.settings.padding,
    baselineOffset: first.settings.baselineOffset,
  };

  const candidateActive = preferredActiveClipId !== undefined ? preferredActiveClipId : sprite.preview.activeClipId;
  const activeClipId =
    candidateActive && updatedClips.some((clip) => clip.id === candidateActive)
      ? candidateActive
      : (updatedClips[0]?.id ?? null);

  useSprite.getState().setClipsAndAlignment(updatedClips, nextAlignment, activeClipId);
  return true;
}

/** Switches to Slice and align and loads `stripAssetId`'s effective boxes into the manual box editor. */
export async function openStripInEditor(stripAssetId: string): Promise<void> {
  const strip = useSprite.getState().strips.find((entry) => entry.assetId === stripAssetId);
  if (!strip) return;
  useSprite.getState().selectStrip(stripAssetId);
  useSprite.getState().setStep('slice');
  await ensureSlice(stripAssetId);
  const view = sliceView(stripAssetId);
  const boxes = view?.result?.boxes ?? [];
  useEditorFlow.getState().loadTarget({ kind: 'strip', stripAssetId }, boxes, view?.state === 'ready');
}

/** Loads a strip-backed clip's effective boxes into the manual box editor. */
export async function openClipInEditor(clipId: string): Promise<void> {
  const state = useSprite.getState();
  const clip = state.clips.find((entry) => entry.id === clipId);
  if (!clip) return;
  state.selectActiveClip(clipId);
  state.setStep('slice');
  if (!clip.stripAssetId) {
    useEditorFlow.setState({ notice: `"${clip.name}" is a single-image clip with no source strip to edit boxes on.` });
    return;
  }
  state.selectStrip(clip.stripAssetId);
  await ensureSlice(clip.stripAssetId);
  const effective = resolveBoxes(clip.boxes, clip.manualBoxes);
  useEditorFlow.getState().loadTarget({ kind: 'clip', clipId: clip.id, stripAssetId: clip.stripAssetId }, effective);
}

/**
 * Applies the draft manual boxes verbatim in exact order, extracting frames with `extractFrames` in the
 * worker (never automatic re-slicing or a uniform grid). When editing a clip, also re-aligns every clip on
 * the shared cell.
 */
export async function applyManualBoxes(): Promise<boolean> {
  const result = await runWork('apply', async () => {
    const flow = useEditorFlow.getState();
    const target = flow.target;
    if (!target) throw new Error('Select a strip or clip before applying boxes.');

    const sprite = useSprite.getState();
    const strip = sprite.strips.find((entry) => entry.assetId === target.stripAssetId);
    if (!strip) throw new Error('The source strip for these boxes is no longer in the project.');

    const boxes = cloneBoxes(flow.draftBoxes);
    if (boxes.length === 0) throw new Error('Add at least one box before applying.');
    const issues = validateBoxes(boxes, strip.image.width, strip.image.height);
    if (issues.length > 0) {
      throw new Error(`Box ${issues[0]!.index + 1}: ${issues[0]!.message}`);
    }

    if (target.kind === 'strip') {
      await applyStripManualBoxes(strip.assetId, boxes);
      // If exactly one full-strip clip was built from this strip, keep it in sync on the shared cell.
      const linked = sprite.clips.filter((clip) => clip.stripAssetId === strip.assetId);
      if (linked.length === 1 && linked[0]!.requestedCount === strip.requestedCount && linked[0]!.requestedCount > 1) {
        const frames = useStripFlow.getState().slices[strip.assetId]?.frames ?? [];
        const updated = sprite.clips.map((clip) =>
          clip.id === linked[0]!.id
            ? { ...clip, manualBoxes: cloneBoxes(boxes), sourceFrames: frames.map(cloneImage) }
            : clip,
        );
        await alignAndCommit(updated, alignSettingsOf(sprite.alignment), sprite.preview.activeClipId);
      }
      useEditorFlow.setState({
        draftBoxes: cloneBoxes(boxes),
        notice: `Applied ${boxes.length} manual ${boxes.length === 1 ? 'box' : 'boxes'} in the exact order shown.`,
      });
      return true;
    }

    const clip = sprite.clips.find((entry) => entry.id === target.clipId);
    if (!clip) throw new Error('That clip is no longer in the project.');
    const frames = await pipelineClient().call('extractFrames', { image: strip.image, boxes });
    // Also mirror onto the strip slice when no other clip uses this strip with different frames.
    const othersUsingStrip = sprite.clips.filter((entry) => entry.stripAssetId === strip.assetId && entry.id !== clip.id);
    if (othersUsingStrip.length === 0) {
      await applyStripManualBoxes(strip.assetId, boxes);
    }
    const nextClips = sprite.clips.map((entry) =>
      entry.id === clip.id
        ? { ...entry, manualBoxes: cloneBoxes(boxes), sourceFrames: frames }
        : entry,
    );
    await alignAndCommit(nextClips, alignSettingsOf(sprite.alignment), clip.id);
    useEditorFlow.setState({
      draftBoxes: cloneBoxes(boxes),
      notice: `Applied ${boxes.length} manual ${boxes.length === 1 ? 'box' : 'boxes'} to "${clip.name}" and updated shared alignment.`,
    });
    return true;
  });
  return result === true;
}

/** Reverts the current target back to its automatic slicer boxes (`manualBoxes = null`). */
export async function resetToAutoBoxes(): Promise<boolean> {
  const result = await runWork('apply', async () => {
    const flow = useEditorFlow.getState();
    const target = flow.target;
    if (!target) return false;
    const sprite = useSprite.getState();

    if (target.kind === 'strip') {
      resetStripManualBoxes(target.stripAssetId);
      const view = sliceView(target.stripAssetId);
      const autoBoxes = view?.result?.boxes ?? [];
      useEditorFlow.getState().resetDraft(autoBoxes);
      useEditorFlow.setState({ notice: 'Restored automatic slicer boxes.' });
      return true;
    }

    const clip = sprite.clips.find((entry) => entry.id === target.clipId);
    if (!clip) return false;
    const strip = sprite.strips.find((entry) => entry.assetId === target.stripAssetId);
    if (!strip) return false;

    const othersUsingStrip = sprite.clips.filter((entry) => entry.stripAssetId === strip.assetId && entry.id !== clip.id);
    if (othersUsingStrip.length === 0) resetStripManualBoxes(strip.assetId);

    const nextClips = sprite.clips.map((entry) =>
      entry.id === clip.id ? { ...entry, manualBoxes: null, sourceFrames: undefined } : entry,
    );
    await alignAndCommit(nextClips, alignSettingsOf(sprite.alignment), clip.id);
    useEditorFlow.getState().resetDraft(clip.boxes);
    useEditorFlow.setState({ notice: `Restored "${clip.name}" to automatic slicer boxes.` });
    return true;
  });
  return result === true;
}

function assertValidFps(fps: number): void {
  if (!Number.isFinite(fps) || fps <= 0 || fps > MAX_FPS) {
    throw new RangeError(`FPS must be between 1 and ${MAX_FPS}.`);
  }
}

export interface NewClipOptions {
  name: string;
  fps: number;
  loop: boolean;
}

/** Creates a named clip from all effective frames (automatic or manual) of `stripAssetId` and aligns all clips together. */
export async function createClipFromStrip(stripAssetId: string, options: NewClipOptions): Promise<string | null> {
  return runWork('clip', async () => {
    const sprite = useSprite.getState();
    const strip = sprite.strips.find((entry) => entry.assetId === stripAssetId);
    if (!strip) throw new Error('Select a strip first.');
    const nameError = validateClipName(options.name, sprite.clips.map((clip) => clip.name));
    if (nameError) throw new Error(nameError);
    assertValidFps(options.fps);

    await ensureSlice(stripAssetId);
    const slice = useStripFlow.getState().slices[stripAssetId];
    if (!slice || slice.state !== 'ready' || !slice.result) {
      throw new Error('Wait for the strip to finish slicing before adding a clip.');
    }
    const effectiveBoxes = resolveBoxes(slice.result.boxes, slice.manualBoxes);
    if (effectiveBoxes.length === 0 || slice.frames.length === 0) {
      throw new Error('This strip has no sliced frames yet. Add and apply at least one box first.');
    }

    const id = newClipId();
    const newClip: EditorClip = {
      id,
      name: options.name.trim(),
      stripAssetId: strip.assetId,
      requestedCount: strip.requestedCount,
      boxes: cloneBoxes(slice.result.boxes),
      manualBoxes: slice.manualBoxes ? cloneBoxes(slice.manualBoxes) : null,
      frameAssetIds: [],
      fps: options.fps,
      loop: options.loop,
      frames: [],
      frameHashes: [],
      sourceFrames: slice.frames.map(cloneImage),
    };

    await alignAndCommit([...sprite.clips, newClip], alignSettingsOf(sprite.alignment), id);
    useEditorFlow.setState({ notice: `Added clip "${newClip.name}" (${effectiveBoxes.length} ${effectiveBoxes.length === 1 ? 'frame' : 'frames'}) and aligned the project.` });
    return id;
  });
}

/** Creates a 1-frame named clip (such as `jump`) from one frame of a sliced strip and aligns all clips on one shared cell. */
export async function createSingleFrameClipFromStrip(
  stripAssetId: string,
  frameIndex: number,
  options: NewClipOptions,
): Promise<string | null> {
  return runWork('clip', async () => {
    const sprite = useSprite.getState();
    const strip = sprite.strips.find((entry) => entry.assetId === stripAssetId);
    if (!strip) throw new Error('Select a strip first.');
    const nameError = validateClipName(options.name, sprite.clips.map((clip) => clip.name));
    if (nameError) throw new Error(nameError);
    assertValidFps(options.fps);

    await ensureSlice(stripAssetId);
    const slice = useStripFlow.getState().slices[stripAssetId];
    if (!slice || slice.state !== 'ready' || !slice.result) {
      throw new Error('Wait for the strip to finish slicing first.');
    }
    const effectiveBoxes = resolveBoxes(slice.result.boxes, slice.manualBoxes);
    const box = effectiveBoxes[frameIndex];
    const frame = slice.frames[frameIndex];
    if (!box || !frame) throw new RangeError(`Frame ${frameIndex + 1} is out of range for this strip.`);

    const id = newClipId();
    const newClip: EditorClip = {
      id,
      name: options.name.trim(),
      stripAssetId: strip.assetId,
      requestedCount: 1,
      boxes: [cloneBoxes([box])[0]!],
      manualBoxes: slice.manualBoxes ? [cloneBoxes([box])[0]!] : null,
      frameAssetIds: [],
      fps: options.fps,
      loop: options.loop,
      frames: [],
      frameHashes: [],
      sourceFrames: [cloneImage(frame)],
    };

    await alignAndCommit([...sprite.clips, newClip], alignSettingsOf(sprite.alignment), id);
    useEditorFlow.setState({ notice: `Added single-frame clip "${newClip.name}" from frame ${frameIndex + 1} and aligned the project.` });
    return id;
  });
}

/** Creates a 1-frame named clip from a standalone image (anchor or uploaded single PNG) and aligns all clips together. */
export async function createSingleFrameClipFromImage(image: RgbaImage, options: NewClipOptions): Promise<string | null> {
  return runWork('clip', async () => {
    const sprite = useSprite.getState();
    const nameError = validateClipName(options.name, sprite.clips.map((clip) => clip.name));
    if (nameError) throw new Error(nameError);
    assertValidFps(options.fps);

    const census = await pipelineClient().call('alphaStats', { image });
    if (census.content === 0) throw new Error('That image has no visible pixels, so it cannot become a clip.');

    const id = newClipId();
    const newClip: EditorClip = {
      id,
      name: options.name.trim(),
      stripAssetId: null,
      requestedCount: 1,
      boxes: [{ x: 0, y: 0, w: image.width, h: image.height }],
      manualBoxes: null,
      frameAssetIds: [],
      fps: options.fps,
      loop: options.loop,
      frames: [],
      frameHashes: [],
      sourceFrames: [cloneImage(image)],
    };

    await alignAndCommit([...sprite.clips, newClip], alignSettingsOf(sprite.alignment), id);
    useEditorFlow.setState({ notice: `Added single-frame clip "${newClip.name}" and aligned the project.` });
    return id;
  });
}

/** Creates a 1-frame named clip from the approved anchor image. */
export function createSingleFrameClipFromAnchor(options: NewClipOptions): Promise<string | null> {
  const anchor = useSprite.getState().anchor;
  if (!anchor) {
    useEditorFlow.setState({ error: 'Approve an anchor first.' });
    return Promise.resolve(null);
  }
  return createSingleFrameClipFromImage(anchor.image, options);
}

/** Decodes an uploaded PNG in the worker and adds it as a single-frame clip aligned with the rest of the project. */
export async function importSingleFrameClipFile(file: File, options: NewClipOptions): Promise<string | null> {
  return runWork('upload-frame', async () => {
    const sprite = useSprite.getState();
    const nameError = validateClipName(options.name, sprite.clips.map((clip) => clip.name));
    if (nameError) throw new Error(nameError);
    assertValidFps(options.fps);
    if (file.size > MAX_ANCHOR_BYTES) throw new RangeError(`${file.name} is larger than 25 MB.`);

    let decoded;
    try {
      decoded = await decodeBytes(new Uint8Array(await file.arrayBuffer()), 'a single-frame clip');
    } catch (error) {
      if (error instanceof RangeError) throw error;
      throw new Error(`${file.name} could not be read as an image: ${messageOf(error)}`, { cause: error });
    }
    const census = await pipelineClient().call('alphaStats', { image: decoded.image });
    if (census.content === 0) throw new Error(`${file.name} has no visible pixels, so it cannot become a clip.`);

    const id = newClipId();
    const newClip: EditorClip = {
      id,
      name: options.name.trim(),
      stripAssetId: null,
      requestedCount: 1,
      boxes: [{ x: 0, y: 0, w: decoded.image.width, h: decoded.image.height }],
      manualBoxes: null,
      frameAssetIds: [],
      fps: options.fps,
      loop: options.loop,
      frames: [],
      frameHashes: [],
      sourceFrames: [cloneImage(decoded.image)],
    };

    await alignAndCommit([...sprite.clips, newClip], alignSettingsOf(sprite.alignment), id);
    useEditorFlow.setState({ notice: `Added single-frame clip "${newClip.name}" from ${file.name} and aligned the project.` });
    return id;
  });
}

/** Updates alignment settings and immediately re-aligns all project clips onto one shared cell in the worker. */
export async function updateAlignmentSettings(
  patch: Partial<Pick<AlignmentSettings, 'horizontal' | 'scaleReference' | 'padding' | 'baselineOffset'>>,
): Promise<boolean> {
  const sprite = useSprite.getState();
  const nextSettings: AlignSettings = {
    horizontal: patch.horizontal ?? sprite.alignment.horizontal,
    scaleReference: patch.scaleReference ?? sprite.alignment.scaleReference,
    padding: patch.padding ?? sprite.alignment.padding,
    baselineOffset: patch.baselineOffset ?? sprite.alignment.baselineOffset,
  };
  if (!Number.isInteger(nextSettings.padding) || nextSettings.padding < 0) return false;
  if (!Number.isInteger(nextSettings.baselineOffset) || nextSettings.baselineOffset < 0) return false;

  if (useEditorFlow.getState().busy !== null) return false;
  if (sprite.clips.length === 0) {
    sprite.setAlignmentSettings(nextSettings);
    return true;
  }

  const result = await runWork('align', () => alignAndCommit(useSprite.getState().clips, nextSettings));
  return result === true;
}

/** Re-aligns every clip in the project against the current anchor and alignment settings. */
export async function realignProjectClips(): Promise<boolean> {
  const sprite = useSprite.getState();
  if (sprite.clips.length === 0) return true;
  const result = await runWork('align', () => alignAndCommit(sprite.clips, alignSettingsOf(sprite.alignment)));
  return result === true;
}

/** Deletes a clip and re-aligns any remaining clips so the shared cell stays tight and consistent. */
export async function deleteClip(clipId: string): Promise<boolean> {
  const result = await runWork('clip', async () => {
    const sprite = useSprite.getState();
    const removed = sprite.clips.find((clip) => clip.id === clipId);
    if (!removed) return false;
    const remaining = sprite.clips.filter((clip) => clip.id !== clipId);
    const nextActive = sprite.preview.activeClipId === clipId ? (remaining[0]?.id ?? null) : sprite.preview.activeClipId;
    await alignAndCommit(remaining, alignSettingsOf(sprite.alignment), nextActive);
    const flow = useEditorFlow.getState();
    if (flow.target?.kind === 'clip' && flow.target.clipId === clipId) {
      const activeStripId = useSprite.getState().activeStripId;
      if (activeStripId) {
        const view = sliceView(activeStripId);
        flow.loadTarget({ kind: 'strip', stripAssetId: activeStripId }, view?.result?.boxes ?? []);
      } else {
        flow.loadTarget(null, []);
      }
    }
    return true;
  });
  return result === true;
}
