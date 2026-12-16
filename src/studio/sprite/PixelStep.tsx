import { useEffect, useLayoutEffect, useRef, type ChangeEvent } from 'react';
import type { RgbaImage } from '../../shared/image/rgba';
import type { DitherMode } from '../../shared/pipeline/pixelize';
import { loadFullSample } from './anchorActions';
import { useAnchorFlow } from './anchorFlow';
import { useSprite } from './spriteStore';
import { PIXEL_DITHER_STRENGTH, PIXEL_MANUAL_GRIDS, PIXEL_PALETTE_SIZES, PIXEL_ZOOMS, usePixelFlow } from './pixelFlow';

/** Paints the native output frame 1:1 onto the canvas; CSS enlarges it nearest-neighbour only. */
function paintFrameToCanvas(canvas: HTMLCanvasElement | null, frame: RgbaImage | null): boolean {
  if (!canvas || !frame) return false;
  if (canvas.width !== frame.width) canvas.width = frame.width;
  if (canvas.height !== frame.height) canvas.height = frame.height;
  const context = canvas.getContext('2d');
  if (!context) return false;
  context.putImageData(new ImageData(frame.data as Uint8ClampedArray<ArrayBuffer>, frame.width, frame.height), 0, 0);
  return true;
}

function rgbCss(colour: readonly number[]): string {
  return `rgb(${colour[0]}, ${colour[1]}, ${colour[2]})`;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

const DITHER_LABELS: Record<DitherMode, string> = { off: 'Off', bayer2: 'Bayer 2×2', bayer4: 'Bayer 4×4' };

/**
 * Pixel-art pass step: one grid and one palette per character (architecture.md §4), detected once
 * across every frame with an honest confidence readout, a manual override that always wins, and a
 * native-resolution PNG sheet export. Everything runs locally in the pipeline worker; no key, no network.
 */
export function PixelStep() {
  const clips = useSprite((state) => state.clips);
  const setStep = useSprite((state) => state.setStep);

  const sampleBusy = useAnchorFlow((state) => state.busy === 'sample-project');
  const source = usePixelFlow((state) => state.source);
  const detection = usePixelFlow((state) => state.detection);
  const manualGrid = usePixelFlow((state) => state.manualGrid);
  const paletteMode = usePixelFlow((state) => state.paletteMode);
  const paletteSize = usePixelFlow((state) => state.paletteSize);
  const dither = usePixelFlow((state) => state.dither);
  const result = usePixelFlow((state) => state.result);
  const busy = usePixelFlow((state) => state.busy);
  const error = usePixelFlow((state) => state.error);
  const previewFrameIndex = usePixelFlow((state) => state.previewFrameIndex);
  const previewZoom = usePixelFlow((state) => state.previewZoom);
  const exportBusy = usePixelFlow((state) => state.exportBusy);
  const exportError = usePixelFlow((state) => state.exportError);
  const exportRecord = usePixelFlow((state) => state.exportRecord);

  const canvasRef = useRef<HTMLCanvasElement>(null);

  // A project with aligned clips becomes the pixel-pass source the moment the step opens.
  useEffect(() => {
    if (usePixelFlow.getState().source === null && useSprite.getState().clips.length > 0) {
      void usePixelFlow.getState().loadProjectFrames();
    }
  }, []);

  const frameCount = result?.frames.length ?? 0;
  const frameIndex = result ? Math.min(previewFrameIndex, Math.max(0, frameCount - 1)) : 0;
  const currentFrame = result?.frames[frameIndex] ?? null;

  // Paint synchronously so the canvas pixels and the §13 snapshot never drift apart.
  useLayoutEffect(() => {
    paintFrameToCanvas(canvasRef.current, currentFrame);
  }, [currentFrame]);

  const loadSample = async () => {
    await loadFullSample();
    await usePixelFlow.getState().loadProjectFrames();
  };

  const onUpload = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    void usePixelFlow.getState().uploadFile(file);
    event.target.value = '';
  };

  const state: 'empty' | 'busy' | 'ready' | 'error' =
    source === null && error === null ? 'empty' : error !== null && result === null ? 'error' : result === null ? 'busy' : 'ready';

  const gridInUse = result?.grid ?? null;
  const gridSourceKind = result ? result.gridSource : 'none';
  const confidenceText = detection ? `confidence ${detection.confidence.toFixed(2)}` : 'not detected yet';

  return (
    <div className="st-pixel-step" data-testid="step-pixel" data-state={state} data-busy={busy ?? ''}>
      {error && (
        <div className="st-banner error" role="alert" data-testid="pixel-error">
          <p>{error}</p>
          <div className="st-row">
            <button
              type="button"
              className="st-btn"
              data-testid="pixel-error-dismiss"
              onClick={() => usePixelFlow.setState({ error: null })}
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {source === null ? (
        <section className="st-panel st-pixel-empty" aria-label="Pixel pass start" data-testid="pixel-empty">
          <div className="st-sec-head">
            <span>PIXEL-ART PASS</span>
            <span className="st-mono st-hint">local · no key</span>
          </div>
          <p className="st-text">
            Convert your character to pixel art: one detected grid and one shared palette across every frame, optional
            ordered dithering, binary alpha, and a native-resolution PNG sheet export. It works on this project's
            aligned frames or any image you upload — everything runs in this browser.
          </p>
          <div className="st-row">
            <button
              type="button"
              className="st-btn-accent lg"
              data-testid="pixel-load-sample"
              disabled={sampleBusy}
              onClick={() => void loadSample()}
            >
              {sampleBusy ? 'Building sample project…' : 'Load sample character'}
            </button>
            <input
              className="st-file st-pixel-upload"
              type="file"
              accept="image/png,image/jpeg,image/webp"
              data-testid="pixel-upload"
              onChange={onUpload}
            />
            <button type="button" className="st-btn lg" data-testid="pixel-go-to-slice" onClick={() => setStep('slice')}>
              Align clips first
            </button>
          </div>
          {busy === 'load' && (
            <div className="st-progress" role="status" data-testid="pixel-busy" data-busy={busy}>
              <span className="st-spinner" aria-hidden="true" />
              <span className="st-mono">DETECTING GRID…</span>
            </div>
          )}
        </section>
      ) : (
        <div className="st-pixel-layout">
          <section className="st-panel st-pixel-player" aria-label="Pixel art preview">
            <div className="st-sec-head">
              <span>PIXEL-ART PASS · {source.label.toUpperCase()}</span>
              <span className={`st-chip ${state === 'ready' ? 'ok' : 'amber'}`} data-testid="pixel-status-chip" data-state={state}>
                {state === 'ready' ? 'CONVERTED LOCALLY · NO KEY' : state === 'error' ? 'ERROR' : 'WORKING…'}
              </span>
            </div>

            <div className="st-pixel-viewport st-checker" data-testid="pixel-preview-stage">
              {currentFrame ? (
                <canvas
                  ref={canvasRef}
                  className="st-pixel-canvas"
                  style={{ width: `${currentFrame.width * previewZoom}px`, height: `${currentFrame.height * previewZoom}px` }}
                  width={currentFrame.width}
                  height={currentFrame.height}
                  role="img"
                  aria-label={`Pixel-art frame ${frameIndex + 1} of ${frameCount}`}
                  data-testid="pixel-preview-canvas"
                  data-native-width={currentFrame.width}
                  data-native-height={currentFrame.height}
                  data-frame-index={frameIndex}
                  data-zoom={previewZoom}
                />
              ) : (
                <div className="st-pixel-canvas-empty st-fine" data-testid="pixel-preview-empty">
                  {busy === 'load' ? 'Detecting the grid…' : 'Converting…'}
                </div>
              )}
            </div>

            <div className="st-pixel-transport" data-testid="pixel-transport">
              <button
                type="button"
                className="st-btn"
                data-testid="pixel-frame-prev"
                disabled={frameCount <= 1 || frameIndex <= 0}
                onClick={() => usePixelFlow.getState().stepPreviewFrame(-1)}
              >
                ◀ Prev
              </button>
              <button
                type="button"
                className="st-btn"
                data-testid="pixel-frame-next"
                disabled={frameCount <= 1 || frameIndex >= frameCount - 1}
                onClick={() => usePixelFlow.getState().stepPreviewFrame(1)}
              >
                Next ▶
              </button>
              <span className="st-mono st-pixel-readout" data-testid="pixel-frame-readout">
                Frame {frameCount > 0 ? frameIndex + 1 : 0} / {frameCount}
              </span>
              <span className="st-spacer" />
              <div className="st-seg" role="group" aria-label="Preview zoom">
                {PIXEL_ZOOMS.map((zoom) => (
                  <button
                    key={zoom}
                    type="button"
                    className={previewZoom === zoom ? 'active' : ''}
                    aria-pressed={previewZoom === zoom}
                    data-testid={`pixel-zoom-${zoom}`}
                    onClick={() => usePixelFlow.getState().setPreviewZoom(zoom)}
                  >
                    ×{zoom}
                  </button>
                ))}
              </div>
            </div>

            <p className="st-mono st-fine st-pixel-output-meta" data-testid="pixel-output-meta">
              {currentFrame
                ? `NATIVE ${currentFrame.width} × ${currentFrame.height} FROM ${source.width} × ${source.height} · ×${previewZoom} PREVIEW`
                : 'NATIVE OUTPUT APPEARS HERE'}
            </p>
          </section>

          <aside className="st-pixel-sidebar" aria-label="Pixel pass controls">
            <section className="st-panel st-source" aria-label="Pixel pass source" data-testid="pixel-source" data-kind={source.kind}>
              <div className="st-sec-head">
                <span>SOURCE</span>
                <span className="st-mono st-hint">
                  {source.frameCount} {source.frameCount === 1 ? 'frame' : 'frames'}
                </span>
              </div>
              <p className="st-mono st-fine" data-testid="pixel-source-meta">
                {source.kind === 'project' ? `PROJECT · ${source.label}` : `UPLOAD · ${source.fileName ?? source.label}`} ·{' '}
                {source.width} × {source.height}
              </p>
              <div className="st-row">
                <button
                  type="button"
                  className="st-btn"
                  data-testid="pixel-use-project"
                  disabled={clips.length === 0 || busy !== null}
                  onClick={() => void usePixelFlow.getState().loadProjectFrames()}
                >
                  Use project frames
                </button>
                <input
                  className="st-file st-pixel-upload"
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  data-testid="pixel-upload"
                  onChange={onUpload}
                />
              </div>
            </section>

            <section className="st-panel st-source" aria-label="Grid" data-testid="pixel-grid-panel">
              <div className="st-sec-head">
                <span>GRID</span>
                <span className="st-mono st-hint">detected once per character</span>
              </div>
              <div className={`st-chip ${detection?.reliable ? 'ok' : 'amber'}`} data-testid="pixel-grid-detection" data-reliable={detection?.reliable === true ? 'true' : 'false'}>
                {detection
                  ? detection.reliable
                    ? `GRID ${detection.x} × ${detection.y} DETECTED · CONFIDENCE ${detection.confidence.toFixed(2)}`
                    : `NO RELIABLE GRID · CONFIDENCE ${detection.confidence.toFixed(2)} — SET A MANUAL GRID`
                  : `GRID ${confidenceText}`}
              </div>
              <label className="st-label" htmlFor="st-pixel-grid">
                <span>Manual grid override</span>
              </label>
              <select
                id="st-pixel-grid"
                className="st-input st-mono"
                data-testid="pixel-grid-manual"
                value={manualGrid === null ? '' : String(manualGrid)}
                disabled={busy !== null}
                onChange={(event) => usePixelFlow.getState().setManualGrid(event.target.value === '' ? null : Number(event.target.value))}
              >
                <option value="">Automatic (detected)</option>
                {PIXEL_MANUAL_GRIDS.map((grid) => (
                  <option key={grid} value={grid}>
                    {grid} × {grid}
                  </option>
                ))}
              </select>
              <p className="st-mono st-fine" data-testid="pixel-grid-source" data-source={gridSourceKind}>
                {gridInUse
                  ? gridSourceKind === 'manual'
                    ? `USING MANUAL GRID ${gridInUse.x} × ${gridInUse.y} — OVERRIDES DETECTION`
                    : `USING DETECTED GRID ${gridInUse.x} × ${gridInUse.y}`
                  : 'GRID APPLIES ONCE A BUILD COMPLETES'}
              </p>
            </section>

            <section className="st-panel st-source" aria-label="Palette" data-testid="pixel-palette-panel">
              <div className="st-sec-head">
                <span>PALETTE</span>
                <span className="st-mono st-hint">one palette, every frame</span>
              </div>
              <div className="st-seg" role="group" aria-label="Palette mode">
                <button
                  type="button"
                  className={paletteMode === 'auto' ? 'active' : ''}
                  aria-pressed={paletteMode === 'auto'}
                  data-testid="pixel-palette-auto"
                  onClick={() => usePixelFlow.getState().setPaletteMode('auto')}
                >
                  Automatic
                </button>
                <button
                  type="button"
                  className={paletteMode === 'pico-8' ? 'active' : ''}
                  aria-pressed={paletteMode === 'pico-8'}
                  data-testid="pixel-palette-pico8"
                  onClick={() => usePixelFlow.getState().setPaletteMode('pico-8')}
                >
                  PICO-8
                </button>
              </div>
              <label className="st-label" htmlFor="st-pixel-palette-size">
                <span>Automatic colour limit</span>
              </label>
              <select
                id="st-pixel-palette-size"
                className="st-input st-mono"
                data-testid="pixel-palette-size"
                value={String(paletteSize)}
                disabled={paletteMode !== 'auto' || busy !== null}
                onChange={(event) => usePixelFlow.getState().setPaletteSize(Number(event.target.value))}
              >
                {PIXEL_PALETTE_SIZES.map((size) => (
                  <option key={size} value={size}>
                    {size} colours
                  </option>
                ))}
              </select>
              {result && (
                <div className="st-pixel-swatches" data-testid="pixel-palette-swatches" data-count={result.palette.length}>
                  {result.palette.map((colour, index) => (
                    <span
                      key={`${colour[0]}-${colour[1]}-${colour[2]}-${index}`}
                      className="st-pixel-swatch"
                      data-testid={`pixel-palette-swatch-${index}`}
                      data-rgb={`${colour[0]},${colour[1]},${colour[2]}`}
                      style={{ backgroundColor: rgbCss(colour) }}
                      role="img"
                      aria-label={`Palette colour ${index + 1}: rgb(${colour[0]}, ${colour[1]}, ${colour[2]})`}
                    />
                  ))}
                </div>
              )}
              <p className="st-mono st-fine" data-testid="pixel-palette-meta">
                {result
                  ? result.paletteSource === 'fixed'
                    ? `${result.paletteName ?? 'Fixed'} · ${result.palette.length} FIXED COLOURS`
                    : `${result.palette.length} COLOURS · SHARED ACROSS ${frameCount} ${frameCount === 1 ? 'FRAME' : 'FRAMES'}`
                  : 'PALETTE APPLIES ONCE A BUILD COMPLETES'}
              </p>
            </section>

            <section className="st-panel st-source" aria-label="Dithering" data-testid="pixel-dither-panel">
              <div className="st-sec-head">
                <span>ORDERED DITHER</span>
                <span className="st-mono st-hint">off by default</span>
              </div>
              <div className="st-seg" role="group" aria-label="Dithering mode">
                {(['off', 'bayer2', 'bayer4'] as const).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    className={dither === mode ? 'active' : ''}
                    aria-pressed={dither === mode}
                    data-testid={`pixel-dither-${mode}`}
                    onClick={() => usePixelFlow.getState().setDither(mode)}
                  >
                    {DITHER_LABELS[mode]}
                  </button>
                ))}
              </div>
              <p className="st-mono st-fine" data-testid="pixel-dither-meta">
                {dither === 'off' ? 'OFF' : `${DITHER_LABELS[dither].toUpperCase()} · STRENGTH ${PIXEL_DITHER_STRENGTH}`}
              </p>
            </section>

            <section className="st-panel st-source" aria-label="Native sheet export" data-testid="pixel-export-panel">
              <div className="st-sec-head">
                <span>NATIVE SHEET</span>
                <span className="st-mono st-hint">one art pixel = one PNG pixel</span>
              </div>
              <button
                type="button"
                className="st-btn-accent lg"
                data-testid="pixel-export-sheet"
                disabled={result === null || exportBusy || busy !== null}
                onClick={() => void usePixelFlow.getState().exportSheet()}
              >
                {exportBusy ? 'Writing PNG…' : 'Export native PNG sheet'}
              </button>
              {exportBusy && (
                <div className="st-progress" role="status" data-testid="pixel-export-busy">
                  <span className="st-spinner" aria-hidden="true" />
                  <span className="st-mono">ENCODING {frameCount} FRAMES…</span>
                </div>
              )}
              {exportError && (
                <p className="st-banner error" role="alert" data-testid="pixel-export-error">
                  {exportError}
                </p>
              )}
              {exportRecord && (
                <div className="st-pixel-export-record" data-testid="pixel-export-done" data-name={exportRecord.name}>
                  <p className="st-mono st-fine" data-testid="pixel-export-file">
                    {exportRecord.name} · {formatBytes(exportRecord.byteLength)}
                  </p>
                  <p className="st-mono st-fine" data-testid="pixel-export-layout">
                    {exportRecord.width} × {exportRecord.height} · {exportRecord.columns} × {exportRecord.rows} cells of{' '}
                    {exportRecord.cellW} × {exportRecord.cellH} · {exportRecord.frameCount} frames
                  </p>
                </div>
              )}
            </section>
          </aside>
        </div>
      )}
    </div>
  );
}
