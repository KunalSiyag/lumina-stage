import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { RgbaImage } from '../../shared/image/rgba';
import { RangeInput } from '../components/RangeInput';
import { RgbaCanvas } from '../components/RgbaCanvas';
import { loadFullSample } from './anchorActions';
import { useAnchorFlow } from './anchorFlow';
import {
  MAX_PREVIEW_FPS,
  MIN_PREVIEW_FPS,
  clampFps,
  clampFrameIndex,
  stepPreviewClock,
} from './previewClock';
import { usePreviewFlow, type PreviewBackdrop, type PreviewZoom } from './previewFlow';
import { useSprite } from './spriteStore';
import type { EditorClip } from './types';

const FPS_PRESETS = [4, 8, 12, 24] as const;

/** Paints straight RGBA pixels onto the preview canvas at native aligned cell dimensions. */
function paintFrameToCanvas(canvas: HTMLCanvasElement | null, frame: RgbaImage | null): boolean {
  if (!canvas || !frame) return false;
  if (canvas.width !== frame.width) canvas.width = frame.width;
  if (canvas.height !== frame.height) canvas.height = frame.height;
  const context = canvas.getContext('2d');
  if (!context) return false;
  context.putImageData(new ImageData(frame.data as Uint8ClampedArray<ArrayBuffer>, frame.width, frame.height), 0, 0);
  return true;
}

function syncCanvasAttributes(canvas: HTMLCanvasElement | null, clip: EditorClip, index: number, hash: string | null): void {
  if (!canvas) return;
  canvas.dataset.clip = clip.name;
  canvas.dataset.frameIndex = String(index);
  canvas.dataset.frameHash = hash ?? '';
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'BUTTON' || target.isContentEditable;
}

/** Animation preview step: plays the selected aligned clip on canvas with a real monotonic rAF clock. */
export function PreviewStep() {
  const anchor = useSprite((state) => state.anchor);
  const clips = useSprite((state) => state.clips);
  const alignment = useSprite((state) => state.alignment);
  const activeClipId = useSprite((state) => state.preview.activeClipId);
  const selectActiveClip = useSprite((state) => state.selectActiveClip);
  const updateClipPlayback = useSprite((state) => state.updateClipPlayback);
  const setStep = useSprite((state) => state.setStep);

  const sampleBusy = useAnchorFlow((state) => state.busy === 'sample-project');
  const sampleError = useAnchorFlow((state) => state.importError);

  const flowClipId = usePreviewFlow((state) => state.clipId);
  const rawFrameIndex = usePreviewFlow((state) => state.frameIndex);
  const playing = usePreviewFlow((state) => state.playing);
  const background = usePreviewFlow((state) => state.background);
  const zoom = usePreviewFlow((state) => state.zoom);
  const showGuides = usePreviewFlow((state) => state.showGuides);
  const setBackground = usePreviewFlow((state) => state.setBackground);
  const setZoom = usePreviewFlow((state) => state.setZoom);
  const setShowGuides = usePreviewFlow((state) => state.setShowGuides);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const fpsInputRef = useRef<HTMLInputElement>(null);
  const [fpsDraft, setFpsDraft] = useState<{ clipId: string; syncedFps: number; text: string } | null>(null);

  const activeClip = clips.find((clip) => clip.id === activeClipId) ?? clips[0] ?? null;
  const frameCount = activeClip?.frames.length ?? 0;
  const frameIndex = activeClip && flowClipId === activeClip.id ? clampFrameIndex(rawFrameIndex, frameCount) : 0;
  const currentFrame = activeClip && frameCount > 0 ? activeClip.frames[frameIndex] ?? null : null;
  const currentHash = activeClip && frameCount > 0 ? activeClip.frameHashes[frameIndex] ?? null : null;

  // Keep preview flow aligned with the currently selected clip and frame count.
  useEffect(() => {
    usePreviewFlow.getState().syncClip(activeClip?.id ?? null, frameCount);
  }, [activeClip?.id, frameCount]);

  // Stop playback and release the animation frame loop when leaving the preview step.
  useEffect(() => {
    return () => {
      usePreviewFlow.getState().pause();
    };
  }, []);

  // Paint the active frame synchronously on commit so canvas pixels and §13 state stay in lockstep.
  useLayoutEffect(() => {
    if (!activeClip || !currentFrame) {
      usePreviewFlow.getState().setDisplayedFrame(null);
      return;
    }
    const painted = paintFrameToCanvas(canvasRef.current, currentFrame);
    syncCanvasAttributes(canvasRef.current, activeClip, frameIndex, currentHash);
    usePreviewFlow.getState().setDisplayedFrame(painted ? currentHash : null);
  }, [activeClip, currentFrame, frameIndex, currentHash]);

  // Real monotonic rAF playback clock: paints new frames synchronously before publishing frameIndex.
  useEffect(() => {
    if (!playing || !activeClip || frameCount <= 0) return;
    let rafId = 0;
    let cancelled = false;

    const tick = (nowMs: number) => {
      if (cancelled) return;
      const sprite = useSprite.getState();
      const clip = sprite.clips.find((entry) => entry.id === sprite.preview.activeClipId) ?? sprite.clips[0] ?? null;
      const flow = usePreviewFlow.getState();
      if (!clip || clip.frames.length === 0 || !flow.playing) return;

      const current = flow.clipId === clip.id ? clampFrameIndex(flow.frameIndex, clip.frames.length) : 0;
      const result = stepPreviewClock(flow.clock, nowMs, {
        frameIndex: current,
        frameCount: clip.frames.length,
        fps: clip.fps,
        loop: clip.loop,
        playing: true,
      });

      if (result.frameIndex !== current) {
        const nextFrame = clip.frames[result.frameIndex]!;
        const nextHash = clip.frameHashes[result.frameIndex] ?? null;
        const painted = paintFrameToCanvas(canvasRef.current, nextFrame);
        syncCanvasAttributes(canvasRef.current, clip, result.frameIndex, nextHash);
        usePreviewFlow.getState().applyTick(clip.id, result, painted ? nextHash : null);
      } else if (!result.playing) {
        usePreviewFlow.getState().applyTick(clip.id, result, flow.displayedFrameHash);
      } else {
        usePreviewFlow.getState().updateClock(result.clock);
      }

      if (result.playing && !cancelled) {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(rafId);
    };
  }, [playing, activeClip, frameCount]);

  const paintNow = useCallback((clip: EditorClip | null, index: number) => {
    if (!clip || clip.frames.length === 0) {
      usePreviewFlow.getState().setDisplayedFrame(null);
      return;
    }
    const safe = clampFrameIndex(index, clip.frames.length);
    const frame = clip.frames[safe]!;
    const hash = clip.frameHashes[safe] ?? null;
    const painted = paintFrameToCanvas(canvasRef.current, frame);
    syncCanvasAttributes(canvasRef.current, clip, safe, hash);
    usePreviewFlow.getState().setDisplayedFrame(painted ? hash : null);
  }, []);

  const handleTogglePlay = useCallback(() => {
    if (!activeClip || frameCount <= 0) return;
    usePreviewFlow.getState().togglePlay(activeClip.id, frameCount, activeClip.loop);
    paintNow(activeClip, usePreviewFlow.getState().frameIndex);
  }, [activeClip, frameCount, paintNow]);

  const handleScrub = useCallback(
    (next: number) => {
      if (!activeClip || frameCount <= 0) return;
      usePreviewFlow.getState().scrub(activeClip.id, next, frameCount);
      paintNow(activeClip, usePreviewFlow.getState().frameIndex);
    },
    [activeClip, frameCount, paintNow],
  );

  const handleStep = useCallback(
    (delta: number) => {
      if (!activeClip || frameCount <= 0) return;
      usePreviewFlow.getState().stepBy(activeClip.id, delta, frameCount, activeClip.loop);
      paintNow(activeClip, usePreviewFlow.getState().frameIndex);
    },
    [activeClip, frameCount, paintNow],
  );

  const handleSelectClip = useCallback(
    (clip: EditorClip) => {
      selectActiveClip(clip.id);
      usePreviewFlow.getState().syncClip(clip.id, clip.frames.length);
      paintNow(clip, usePreviewFlow.getState().frameIndex);
    },
    [selectActiveClip, paintNow],
  );

  const applyFps = useCallback(
    (nextFps: number) => {
      if (!activeClip) return;
      const clamped = clampFps(nextFps);
      setFpsDraft(null);
      if (clamped !== activeClip.fps) {
        updateClipPlayback(activeClip.id, { fps: clamped });
        usePreviewFlow.getState().resetClock();
      }
    },
    [activeClip, updateClipPlayback],
  );

  const applyFpsRef = useRef(applyFps);
  useEffect(() => {
    applyFpsRef.current = applyFps;
  }, [applyFps]);

  // Allow direct DOM `input` events on the numeric FPS input as well as standard typing.
  useEffect(() => {
    const element = fpsInputRef.current;
    if (!element) return;
    const handleNativeInput = () => {
      const parsed = Number(element.value);
      if (Number.isInteger(parsed) && parsed >= MIN_PREVIEW_FPS && parsed <= MAX_PREVIEW_FPS) {
        applyFpsRef.current(parsed);
      }
    };
    element.addEventListener('input', handleNativeInput);
    return () => element.removeEventListener('input', handleNativeInput);
  }, [activeClip?.id]);

  // Keyboard shortcuts: Space toggles playback, Left/Right step single frames.
  useEffect(() => {
    if (!activeClip || frameCount <= 0) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || isEditableTarget(event.target)) return;
      if (event.key === ' ') {
        event.preventDefault();
        handleTogglePlay();
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        handleStep(-1);
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        handleStep(1);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeClip, frameCount, handleTogglePlay, handleStep]);

  if (!activeClip || frameCount === 0 || !currentFrame) {
    return (
      <section className="st-panel st-source" data-testid="step-preview" data-state="empty">
        <div className="st-sec-head">
          <span>ANIMATION PREVIEW</span>
          <span className="st-chip">No aligned clips yet</span>
        </div>
        <div data-testid="preview-empty">
          <p className="st-text">
            {anchor
              ? 'Create and align at least one clip in Slice and align, or load the full sample sprite project to test playback right away.'
              : 'Approve an anchor and align a clip first, or load the full sample sprite project (idle, walk, and jump) with no key required.'}
          </p>
          {sampleError && (
            <p className="st-banner error" role="alert" data-testid="preview-sample-error">
              {sampleError}
            </p>
          )}
          <div className="st-row">
            <button
              type="button"
              className="st-btn-accent lg"
              data-testid="preview-load-sample"
              disabled={sampleBusy}
              onClick={() => void loadFullSample()}
            >
              {sampleBusy ? 'Building sample project…' : 'Load sample sprite project'}
            </button>
            <button
              type="button"
              className="st-btn lg"
              data-testid={anchor ? 'preview-go-to-slice' : 'preview-go-to-anchor'}
              onClick={() => setStep(anchor ? 'slice' : 'anchor')}
            >
              {anchor ? 'Go to Slice and align' : 'Go to Anchor'}
            </button>
          </div>
        </div>
      </section>
    );
  }

  const dwellMs = Math.round(1000 / activeClip.fps);
  const cell = alignment.cell ?? { w: currentFrame.width, h: currentFrame.height };
  const baselineY = cell.h - 1 - alignment.baselineOffset;
  const pivotPx = { x: cell.w * alignment.pivot.x, y: cell.h * alignment.pivot.y };
  const fpsInputValue =
    fpsDraft && fpsDraft.clipId === activeClip.id && fpsDraft.syncedFps === activeClip.fps
      ? fpsDraft.text
      : String(activeClip.fps);

  const backdropClass =
    background === 'checker'
      ? 'st-checker'
      : background === 'light'
        ? 'st-preview-bg-light'
        : 'st-preview-bg-dark';

  const canvasStyle =
    zoom === 'fit'
      ? undefined
      : {
          width: `${currentFrame.width * (zoom === '2x' ? 2 : 1)}px`,
          height: `${currentFrame.height * (zoom === '2x' ? 2 : 1)}px`,
        };

  return (
    <div className="st-preview-step" data-testid="step-preview" data-state="ready">
      <section className="st-panel st-preview-player" aria-label="Animation player">
        <div className="st-sec-head">
          <span>ANIMATION PREVIEW · {activeClip.name.toUpperCase()}</span>
          <span
            className={`st-chip ${playing ? 'ok' : 'amber'}`}
            data-testid="preview-status-chip"
            data-playing={playing ? 'true' : 'false'}
          >
            {playing ? `Playing · ${activeClip.fps} fps` : `Paused · Frame ${frameIndex + 1} / ${frameCount}`}
          </span>
        </div>

        <div
          className={`st-preview-viewport ${backdropClass}${zoom !== 'fit' ? ' zoomed' : ''}`}
          data-testid="preview-stage"
          data-background={background}
          data-zoom={zoom}
        >
          <div className={`st-preview-canvas-wrap${zoom === 'fit' ? ' fit' : ''}`}>
            <canvas
              ref={canvasRef}
              className={`st-preview-canvas${zoom === 'fit' ? ' fit' : ''}`}
              style={canvasStyle}
              width={currentFrame.width}
              height={currentFrame.height}
              role="img"
              aria-label={`Preview of ${activeClip.name}, frame ${frameIndex + 1} of ${frameCount}`}
              data-testid="preview-canvas"
              data-clip={activeClip.name}
              data-frame-index={frameIndex}
              data-frame-hash={currentHash ?? ''}
            />
            {showGuides && (
              <svg
                className="st-align-guides"
                viewBox={`0 0 ${currentFrame.width} ${currentFrame.height}`}
                preserveAspectRatio="none"
                aria-hidden="true"
                data-testid="preview-guides"
              >
                <line
                  x1={currentFrame.width / 2}
                  y1={0}
                  x2={currentFrame.width / 2}
                  y2={currentFrame.height}
                  vectorEffect="non-scaling-stroke"
                  className="st-guide-pivot"
                />
                <line
                  x1={0}
                  y1={baselineY + 0.5}
                  x2={currentFrame.width}
                  y2={baselineY + 0.5}
                  vectorEffect="non-scaling-stroke"
                  className="st-guide-baseline"
                />
              </svg>
            )}
          </div>
        </div>

        <div className="st-preview-transport" data-testid="preview-transport">
          <div className="st-preview-transport-row">
            <button
              type="button"
              className="st-btn-accent lg"
              data-testid="preview-play"
              data-playing={playing ? 'true' : 'false'}
              aria-pressed={playing}
              onClick={handleTogglePlay}
            >
              {playing ? '❚❚ Pause' : '▶ Play'}
            </button>
            <button
              type="button"
              className="st-btn"
              aria-label="Previous frame"
              data-testid="preview-prev"
              disabled={frameCount <= 1 || (!activeClip.loop && frameIndex <= 0)}
              onClick={() => handleStep(-1)}
            >
              ◀ Prev
            </button>
            <button
              type="button"
              className="st-btn"
              aria-label="Next frame"
              data-testid="preview-next"
              disabled={frameCount <= 1 || (!activeClip.loop && frameIndex >= frameCount - 1)}
              onClick={() => handleStep(1)}
            >
              Next ▶
            </button>
            <label className="st-check st-preview-loop-toggle">
              <input
                type="checkbox"
                data-testid="preview-loop"
                checked={activeClip.loop}
                onChange={(event) => updateClipPlayback(activeClip.id, { loop: event.target.checked })}
              />
              <span>Loop</span>
            </label>
            <span className="st-spacer" />
            <span className="st-mono st-preview-readout" data-testid="preview-frame-readout">
              Frame {frameIndex + 1} / {frameCount} <span className="st-fine">(index {frameIndex})</span>
            </span>
          </div>

          <div className="st-preview-scrub-row">
            <span className="st-mono st-fine">0</span>
            <RangeInput
              className="st-range st-preview-scrub"
              label="Scrub animation frame"
              testId="preview-scrub"
              min={0}
              max={Math.max(0, frameCount - 1)}
              step={1}
              disabled={frameCount <= 1}
              value={frameIndex}
              onValueChange={handleScrub}
            />
            <span className="st-mono st-fine">{Math.max(0, frameCount - 1)}</span>
          </div>
        </div>

        <div className="st-preview-filmstrip-wrap">
          <div className="st-sec-head">
            <span>FILMSTRIP · CLICK A FRAME TO SCRUB</span>
            <span className="st-mono st-hint">{dwellMs} ms / frame</span>
          </div>
          <div className="st-preview-filmstrip" data-testid="preview-filmstrip" data-count={frameCount}>
            {activeClip.frames.map((frame, index) => {
              const isCurrent = index === frameIndex;
              const hash = activeClip.frameHashes[index] ?? '';
              return (
                <button
                  key={activeClip.frameAssetIds[index] ?? index}
                  type="button"
                  className={`st-preview-thumb${isCurrent ? ' active' : ''}`}
                  aria-pressed={isCurrent}
                  aria-label={`Jump to frame ${index + 1} (index ${index})`}
                  data-testid={`preview-thumb-${index}`}
                  data-active={isCurrent ? 'true' : 'false'}
                  data-hash={hash}
                  onClick={() => handleScrub(index)}
                >
                  <span className={`st-preview-thumb-art ${backdropClass}`}>
                    <RgbaCanvas
                      image={frame}
                      label={`${activeClip.name} frame ${index + 1}`}
                      testId={`preview-thumb-canvas-${index}`}
                      className="st-preview-thumb-canvas"
                    />
                  </span>
                  <span className="st-mono st-preview-thumb-idx">
                    #{index + 1} · {index}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </section>

      <aside className="st-preview-sidebar" aria-label="Preview controls">
        <section className="st-panel st-source" aria-label="Clips" data-testid="preview-clips">
          <div className="st-sec-head">
            <span>CLIPS ({clips.length})</span>
            <span className="st-hint">Shared cell</span>
          </div>
          <ul className="st-preview-clip-list">
            {clips.map((clip) => {
              const isActive = clip.id === activeClip.id;
              return (
                <li key={clip.id}>
                  <button
                    type="button"
                    className={`st-strip-item st-preview-clip-btn${isActive ? ' active' : ''}`}
                    aria-pressed={isActive}
                    data-testid={`preview-clip-${clip.id}`}
                    data-clip-name={clip.name}
                    data-active={isActive ? 'true' : 'false'}
                    onClick={() => handleSelectClip(clip)}
                  >
                    <span className="st-strip-item-label">{clip.name}</span>
                    <span className="st-mono st-fine">
                      {clip.frames.length} {clip.frames.length === 1 ? 'frame' : 'frames'} · {clip.fps} fps
                      {clip.loop ? ' · loop' : ' · once'}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>

        <section className="st-panel st-source" aria-label="Playback timing" data-testid="preview-timing">
          <div className="st-sec-head">
            <span>FRAME RATE</span>
            <span className="st-mono st-hint" data-testid="preview-fps-label">
              {activeClip.fps} fps · {dwellMs} ms/frame
            </span>
          </div>

          <div className="st-preview-fps-controls">
            <RangeInput
              className="st-range st-preview-fps-slider"
              label="Frames per second"
              testId="preview-fps-slider"
              min={MIN_PREVIEW_FPS}
              max={MAX_PREVIEW_FPS}
              step={1}
              value={activeClip.fps}
              onValueChange={applyFps}
            />
            <input
              ref={fpsInputRef}
              className="st-input st-mono st-box-num"
              type="number"
              aria-label="FPS value"
              min={MIN_PREVIEW_FPS}
              max={MAX_PREVIEW_FPS}
              step={1}
              data-testid="preview-fps"
              value={fpsInputValue}
              onChange={(event) => {
                const raw = event.target.value;
                setFpsDraft({ clipId: activeClip.id, syncedFps: activeClip.fps, text: raw });
                const parsed = Number(raw);
                if (raw !== '' && Number.isInteger(parsed) && parsed >= MIN_PREVIEW_FPS && parsed <= MAX_PREVIEW_FPS) {
                  applyFps(parsed);
                }
              }}
              onBlur={() => setFpsDraft(null)}
            />
          </div>

          <div className="st-preview-presets" role="group" aria-label="FPS presets">
            {FPS_PRESETS.map((preset) => (
              <button
                key={preset}
                type="button"
                className={`st-btn st-mono${activeClip.fps === preset ? ' active' : ''}`}
                aria-pressed={activeClip.fps === preset}
                data-testid={`preview-fps-preset-${preset}`}
                onClick={() => applyFps(preset)}
              >
                {preset} fps
              </button>
            ))}
          </div>

          <p className="st-fine st-preview-shortcuts">Space: play / pause · ← / →: step frame</p>
        </section>

        <section className="st-panel st-source" aria-label="Viewport options">
          <div className="st-sec-head">
            <span>VIEWPORT &amp; CELL</span>
          </div>

          <div className="st-preview-opt-group">
            <span className="st-label">Backdrop</span>
            <div className="st-seg" role="group" aria-label="Preview backdrop">
              {(['checker', 'dark', 'light'] as readonly PreviewBackdrop[]).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  className={background === mode ? 'active' : ''}
                  aria-pressed={background === mode}
                  data-testid={`preview-bg-${mode}`}
                  onClick={() => setBackground(mode)}
                >
                  {mode === 'checker' ? 'Checker' : mode === 'dark' ? 'Dark' : 'Light'}
                </button>
              ))}
            </div>
          </div>

          <div className="st-preview-opt-group">
            <span className="st-label">Zoom</span>
            <div className="st-seg" role="group" aria-label="Preview zoom">
              {(['fit', '1x', '2x'] as readonly PreviewZoom[]).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  className={zoom === mode ? 'active' : ''}
                  aria-pressed={zoom === mode}
                  data-testid={`preview-zoom-${mode}`}
                  onClick={() => setZoom(mode)}
                >
                  {mode === 'fit' ? 'Fit' : mode === '1x' ? '1×' : '2×'}
                </button>
              ))}
            </div>
          </div>

          <label className="st-check st-preview-guides-check">
            <input
              type="checkbox"
              data-testid="preview-show-guides"
              checked={showGuides}
              onChange={(event) => setShowGuides(event.target.checked)}
            />
            <span>Show baseline &amp; centre guides</span>
          </label>

          <dl className="st-meta st-preview-meta" data-testid="preview-meta">
            <dt>Cell</dt>
            <dd className="st-mono">
              {cell.w} × {cell.h} px
            </dd>
            <dt>Pivot</dt>
            <dd className="st-mono">
              ({alignment.pivot.x}, {alignment.pivot.y}) · {pivotPx.x}, {pivotPx.y} px
            </dd>
            <dt>Frame</dt>
            <dd className="st-mono" title={currentHash ?? ''}>
              {currentHash ? `${currentHash.slice(0, 14)}…` : 'none'}
            </dd>
          </dl>

          <div className="st-row">
            <button type="button" className="st-btn" data-testid="preview-edit-clips" onClick={() => setStep('slice')}>
              Back to Slice and align
            </button>
          </div>
        </section>
      </aside>
    </div>
  );
}
