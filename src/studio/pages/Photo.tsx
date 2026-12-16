import { useEffect, type ChangeEvent } from 'react';
import { registerAutomation } from '../automation';
import { PageHeader } from '../components/PageHeader';
import { RangeInput } from '../components/RangeInput';
import { RgbaCanvas } from '../components/RgbaCanvas';
import { photoSnapshot } from '../photo/photoAutomation';
import {
  IDLE_FRAME_COUNT,
  MAX_CYCLE_FPS,
  MIN_CYCLE_FPS,
  WALK_FRAME_COUNT,
  usePhoto,
  type PhotoCyclesState,
} from '../photo/photoStore';
import type { CycleKind } from '../../shared/pipeline/cycles';
import { clampFrameIndex } from '../sprite/previewClock';
import '../photo/photo.css';

const CYCLES: readonly { kind: CycleKind; label: string; frames: number }[] = [
  { kind: 'idle', label: 'Idle bob', frames: IDLE_FRAME_COUNT },
  { kind: 'walk', label: 'Walk', frames: WALK_FRAME_COUNT },
];

function ignoresKeys(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable || target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.tagName === 'BUTTON') return true;
  return target.closest('[role="dialog"]') !== null;
}

function keyCss(rgb: readonly number[] | null): string {
  return rgb && rgb.length === 3 ? `rgb(${rgb.map((c) => Math.round(c)).join(', ')})` : 'transparent';
}

/**
 * The Photo to Sprite experiment: upload a photo (or open the bundled clay knight), the background
 * is cut out locally — alpha first, border-keyed chroma fallback — and both an idle-bob and a walk
 * cycle are built from the cutout on one shared cell, playable and exportable as a PNG sheet.
 * Everything is local pixel work in the pipeline worker; no key, no generation calls.
 */
export function PhotoPage() {
  const status = usePhoto((state) => state.status);
  const error = usePhoto((state) => state.error);
  const source = usePhoto((state) => state.source);
  const sourceImage = usePhoto((state) => state.sourceImage);
  const cutout = usePhoto((state) => state.cutout);
  const cycles = usePhoto((state) => state.cycles);
  const preview = usePhoto((state) => state.preview);
  const exportBusy = usePhoto((state) => state.exportBusy);
  const exportError = usePhoto((state) => state.exportError);
  const lastExport = usePhoto((state) => state.lastExport);

  const busy = status === 'loading';
  const activeCycle: PhotoCyclesState[keyof PhotoCyclesState] | null = cycles ? cycles[preview.cycle] : null;
  const frameCount = activeCycle ? activeCycle.frames.length : 0;
  const frameIndex = clampFrameIndex(preview.frameIndex, frameCount);
  const currentFrame = activeCycle && frameCount > 0 ? activeCycle.frames[frameIndex] ?? null : null;
  const activeFps = activeCycle ? preview.fps[activeCycle.kind] : 8;
  const keyRgb = cutout?.key ? [...cutout.key] : null;

  useEffect(() => registerAutomation('photo', photoSnapshot), []);

  useEffect(() => {
    if (usePhoto.getState().status === 'idle') void usePhoto.getState().loadSample();
  }, []);

  // Real monotonic rAF playback: the store owns the clock, the page owns the loop's lifetime.
  useEffect(() => {
    if (!preview.playing || frameCount <= 0) return;
    let rafId = 0;
    let cancelled = false;
    const tick = (nowMs: number) => {
      if (cancelled) return;
      const state = usePhoto.getState();
      if (state.preview.playing && state.cycles) {
        state.tick(nowMs);
        rafId = window.requestAnimationFrame(tick);
      }
    };
    rafId = window.requestAnimationFrame(tick);
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(rafId);
    };
  }, [preview.playing, frameCount]);

  // Keyboard: Space toggles playback, arrows step one frame (paused).
  useEffect(() => {
    const down = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey || ignoresKeys(event.target)) return;
      if (event.key === ' ') {
        event.preventDefault();
        usePhoto.getState().togglePlay();
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        usePhoto.getState().stepFrames(1);
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        usePhoto.getState().stepFrames(-1);
      }
    };
    window.addEventListener('keydown', down);
    return () => window.removeEventListener('keydown', down);
  }, []);

  const onUpload = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    void usePhoto.getState().upload(file);
  };

  const step = (delta: -1 | 1) => usePhoto.getState().stepFrames(delta);

  return (
    <div className="st-photo" data-testid="page-photo">
      <PageHeader
        crumb
        kicker="EXPERIMENT 06 · CUTOUT & LOOPS"
        heading="Photo to Sprite"
        lead="Open a photo with a plain background, let the studio cut the subject out and build an idle-bob and a walk cycle from it — all locally, no key needed."
      />

      <div className="st-photo-workspace">
        <div className="st-photo-main">
          <section
            className="st-panel st-photo-cut"
            aria-label="Photo cutout"
            data-testid="photo-status"
            data-status={status}
            data-source-kind={source?.kind ?? ''}
          >
            <div className="st-photo-labels st-mono">
              <span>
                SOURCE <strong data-testid="photo-source-name">{source?.name ?? '—'}</strong>
              </span>
              <span>
                DIMS <strong>{source ? `${source.width}×${source.height}` : '—'}</strong>
              </span>
              <span>
                PATH <strong data-testid="photo-cutout-path">{cutout ? (cutout.path === 'chroma' ? 'CHROMA KEY' : 'SOURCE ALPHA') : '—'}</strong>
              </span>
              <span className={`st-photo-chip${busy ? ' busy' : ''}`} data-testid="photo-chip">
                {busy ? 'CUTTING OUT LOCALLY…' : cutout ? 'CUT OUT LOCALLY · NO KEY' : ''}
              </span>
            </div>

            {status === 'error' ? (
              <div className="st-banner error" role="alert" data-testid="photo-error">
                <p>{error}</p>
                <button type="button" className="st-btn" data-testid="photo-retry" onClick={() => void usePhoto.getState().loadSample()}>
                  Load the sample photo again
                </button>
              </div>
            ) : (
              <div className="st-photo-pair">
                <figure className="st-photo-fig" data-testid="photo-source-fig">
                  <div className="st-photo-figwrap st-photo-bg-dark">
                    {sourceImage ? (
                      <RgbaCanvas image={sourceImage} label="The source photo" testId="photo-source" className="st-photo-canvas" />
                    ) : (
                      <div className="st-photo-empty st-fine" data-testid="photo-source-empty">
                        Open the sample or upload a photo.
                      </div>
                    )}
                  </div>
                  <figcaption className="st-mono">SOURCE PHOTO</figcaption>
                </figure>
                <figure className="st-photo-fig" data-testid="photo-cutout-fig">
                  <div className="st-photo-figwrap st-checker" data-testid="photo-cutout-stage">
                    {cutout ? (
                      <RgbaCanvas image={cutout.image} label="The cutout subject on transparency" testId="photo-cutout" className="st-photo-canvas" />
                    ) : (
                      <div className="st-photo-empty st-fine" data-testid="photo-cutout-empty">
                        The cut subject appears here on transparency.
                      </div>
                    )}
                  </div>
                  <figcaption className="st-mono">CUTOUT · TRANSPARENT</figcaption>
                </figure>
              </div>
            )}

            {cutout && (
              <div className="st-photo-key" data-testid="photo-key">
                <span className="st-photo-key-label st-mono">BACKGROUND KEY</span>
                <span
                  className="st-photo-key-swatch"
                  data-testid="photo-key-swatch"
                  data-rgb={keyCss(keyRgb)}
                  style={{ backgroundColor: keyCss(keyRgb) }}
                  role="img"
                  aria-label={keyRgb ? `Detected key colour rgb(${keyRgb.join(', ')})` : 'No chroma key needed; the photo carried its own alpha'}
                />
                <span className="st-mono" data-testid="photo-key-rgb">
                  {keyRgb ? `rgb(${keyRgb.map((c) => Math.round(c)).join(', ')})` : 'source alpha'}
                </span>
                <span className="st-fine" data-testid="photo-key-source">
                  {cutout.path === 'chroma' ? 'detected from the photo border' : 'kept from the photo’s own alpha'}
                </span>
                <span className="st-spacer" />
                <span className="st-fine st-mono" data-testid="photo-key-meta">
                  removed {cutout.removed.toLocaleString('en-US')} px
                  {cutout.unmixedEdges > 0 ? ` · ${cutout.unmixedEdges.toLocaleString('en-US')} edges un-mixed` : ''}
                </span>
              </div>
            )}
          </section>

          <section
            className="st-panel st-photo-cycles"
            aria-label="Locally built cycles"
            data-testid="photo-cycles"
            data-ready={cycles ? 'true' : 'false'}
            data-cycle={preview.cycle}
          >
            <div className="st-sec-head">
              <span>CYCLES</span>
              <span className="st-hint">built locally · both loop</span>
            </div>

            <div className="st-seg st-photo-cycle-seg" role="group" aria-label="Cycle">
              {CYCLES.map((entry) => (
                <button
                  key={entry.kind}
                  type="button"
                  className={preview.cycle === entry.kind ? 'active' : ''}
                  aria-pressed={preview.cycle === entry.kind}
                  data-testid={`photo-cycle-${entry.kind}`}
                  onClick={() => usePhoto.getState().selectCycle(entry.kind)}
                >
                  {entry.label} · {entry.frames}f
                </button>
              ))}
            </div>

            <div className="st-photo-stage st-checker" data-testid="photo-preview-stage" data-cycle={preview.cycle}>
              {currentFrame ? (
                <RgbaCanvas
                  image={currentFrame}
                  label={`${preview.cycle} cycle, frame ${frameIndex + 1} of ${frameCount}`}
                  testId="photo-preview"
                  className="st-photo-preview-canvas"
                />
              ) : (
                <div className="st-photo-overlay st-fine" data-testid="photo-preview-empty">
                  {busy ? 'Building the cycles locally…' : 'Cut out a photo to build the cycles here.'}
                </div>
              )}
              {currentFrame && (
                <p className="st-photo-stage-hint st-mono">SHARED CELL {cycles?.cell.w}×{cycles?.cell.h} · PIVOT BOTTOM-CENTRE</p>
              )}
            </div>

            <div className="st-photo-transport" data-testid="photo-transport">
              <button
                type="button"
                className="st-btn-accent"
                data-testid="photo-preview-play"
                data-playing={preview.playing ? 'true' : 'false'}
                aria-pressed={preview.playing}
                disabled={frameCount <= 0}
                onClick={() => usePhoto.getState().togglePlay()}
              >
                {preview.playing ? '❚❚ Pause' : '▶ Play'}
              </button>
              <button
                type="button"
                className="st-btn"
                aria-label="Previous frame"
                data-testid="photo-preview-prev"
                disabled={frameCount <= 1}
                onClick={() => step(-1)}
              >
                ◀ Prev
              </button>
              <button
                type="button"
                className="st-btn"
                aria-label="Next frame"
                data-testid="photo-preview-next"
                disabled={frameCount <= 1}
                onClick={() => step(1)}
              >
                Next ▶
              </button>
              <span className="st-chip" data-testid="photo-preview-loop">Loop</span>
              <span className="st-spacer" />
              <span className="st-mono st-photo-readout" data-testid="photo-preview-frame">
                Frame {frameCount > 0 ? frameIndex + 1 : 0} / {frameCount}
              </span>
            </div>

            <div className="st-photo-scrub-row">
              <span className="st-mono st-fine">0</span>
              <RangeInput
                label="Scrub cycle frame"
                testId="photo-preview-scrub"
                min={0}
                max={Math.max(0, frameCount - 1)}
                step={1}
                disabled={frameCount <= 1}
                value={frameIndex}
                onValueChange={(next) => usePhoto.getState().scrub(next)}
              />
              <span className="st-mono st-fine">{Math.max(0, frameCount - 1)}</span>
            </div>

            <div className="st-photo-fps-row">
              <span className="st-photo-controls-label st-mono">FRAME RATE</span>
              <RangeInput
                label="Frames per second"
                testId="photo-preview-fps"
                min={MIN_CYCLE_FPS}
                max={MAX_CYCLE_FPS}
                step={1}
                value={activeFps}
                onValueChange={(next) => usePhoto.getState().setFps(next)}
              />
              <output className="st-mono" data-testid="photo-preview-fps-value">
                {activeFps} fps · {Math.round(1000 / activeFps)} ms/frame
              </output>
            </div>

            <div className="st-photo-filmstrip" data-testid="photo-filmstrip" data-count={frameCount} data-cycle={preview.cycle}>
              {activeCycle?.frames.map((frame, index) => {
                const isActive = index === frameIndex;
                return (
                  <button
                    key={index}
                    type="button"
                    className={`st-photo-thumb${isActive ? ' active' : ''}`}
                    aria-pressed={isActive}
                    aria-label={`Jump to ${preview.cycle} frame ${index + 1}`}
                    data-testid={`photo-frame-${preview.cycle}-${index}`}
                    data-active={isActive ? 'true' : 'false'}
                    data-hash={activeCycle.frameHashes[index] ?? ''}
                    onClick={() => usePhoto.getState().scrub(index)}
                  >
                    <span className="st-photo-thumb-art st-checker">
                      <RgbaCanvas
                        image={frame}
                        label={`${preview.cycle} frame ${index + 1}`}
                        testId={`photo-frame-${preview.cycle}-${index}-canvas`}
                        className="st-photo-thumb-canvas"
                      />
                    </span>
                    <span className="st-mono st-photo-thumb-idx">#{index + 1}</span>
                  </button>
                );
              })}
              {frameCount === 0 && (
                <p className="st-fine st-photo-note" data-testid="photo-filmstrip-empty">
                  No frames yet — the cycles build as soon as a photo is cut out.
                </p>
              )}
            </div>
          </section>
        </div>

        <aside className="st-photo-side">
          <section className="st-panel st-pad" aria-label="Photo source" data-testid="photo-source-panel">
            <div className="st-sec-head">
              <span>SOURCE PHOTO</span>
              <span className="st-hint">no key required</span>
            </div>
            <p className="st-fine">
              The bundled clay knight ships with the app. Upload any PNG or JPEG with a plain background and the
              studio detects the key colour from its border itself.
            </p>
            <div className="st-row">
              <button
                type="button"
                className="st-btn-accent"
                data-testid="photo-load-sample"
                disabled={busy}
                onClick={() => void usePhoto.getState().loadSample()}
              >
                Load the bundled sample
              </button>
            </div>
            <label className="st-photo-upload">
              <input
                type="file"
                accept="image/png,image/jpeg"
                data-testid="photo-upload"
                aria-label="Upload a photo with a plain background"
                onChange={onUpload}
              />
              <span className="st-btn">Upload a photo…</span>
            </label>
          </section>

          <section className="st-panel st-pad" aria-label="Export sheet" data-testid="photo-export-panel">
            <div className="st-sec-head">
              <span>EXPORT SHEET</span>
              <span className="st-hint">PNG · uniform grid</span>
            </div>
            <p className="st-fine">
              Each cycle exports through the standard sheet writer: every frame on the shared
              {cycles ? ` ${cycles.cell.w}×${cycles.cell.h}` : ''} cell, read back and verified before the download
              is reported.
            </p>
            <div className="st-row st-photo-export-row">
              <button
                type="button"
                className="st-btn"
                data-testid="photo-export-idle"
                disabled={!cycles || exportBusy !== null}
                onClick={() => void usePhoto.getState().exportSheet('idle')}
              >
                {exportBusy === 'idle' ? 'Exporting…' : `Idle · ${IDLE_FRAME_COUNT} frames`}
              </button>
              <button
                type="button"
                className="st-btn-accent"
                data-testid="photo-export-walk"
                disabled={!cycles || exportBusy !== null}
                onClick={() => void usePhoto.getState().exportSheet('walk')}
              >
                {exportBusy === 'walk' ? 'Exporting…' : `Walk · ${WALK_FRAME_COUNT} frames`}
              </button>
            </div>
            {exportError && (
              <p className="st-notice" role="alert" data-testid="photo-export-error">
                {exportError}
              </p>
            )}
            {lastExport && (
              <p className="st-fine st-photo-export-result" data-testid="photo-export-result" data-verified={lastExport.verified ? 'true' : 'false'}>
                Saved <strong className="st-mono">{lastExport.name}</strong> ({lastExport.width}×{lastExport.height},{' '}
                {lastExport.frameCount} frames, {Math.round(lastExport.byteLength / 1024)} KB).{' '}
                {lastExport.verified
                  ? 'Read back: every cell matches the preview.'
                  : 'Read back: some cells differ from the preview.'}
              </p>
            )}
          </section>

          <section className="st-panel st-pad" aria-label="How it works" data-testid="photo-guide">
            <div className="st-sec-head">
              <span>HOW IT WORKS</span>
            </div>
            <dl className="st-photo-keys">
              <dt>CUTOUT</dt>
              <dd>Photos that already carry alpha keep it; opaque photos get their key colour inferred from the border ring and the connected background removed, edges un-mixed.</dd>
              <dt>CYCLES</dt>
              <dd>An idle bob (6 frames) and a walk (8 frames) are built locally from the cutout — one shared cell, one bottom-centre pivot, no generation call.</dd>
              <dt>LOOP</dt>
              <dd>Every cycle is periodic, so the last frame flows into the first with no scale or offset jump.</dd>
              <dt>EXPORT</dt>
              <dd>The sheet writer lays the frames out on a uniform grid, keeps the transparent background, and the download is read back cell by cell.</dd>
            </dl>
          </section>
        </aside>
      </div>
    </div>
  );
}
