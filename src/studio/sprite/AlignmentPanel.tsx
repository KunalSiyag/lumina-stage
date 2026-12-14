import type { HorizontalMode, ScaleReference } from '../../shared/store/types';
import { RgbaCanvas } from '../components/RgbaCanvas';
import { realignProjectClips, updateAlignmentSettings } from './editorActions';
import { useEditorFlow } from './editorFlow';
import { useSprite } from './spriteStore';

export function AlignmentPanel() {
  const anchor = useSprite((state) => state.anchor);
  const clips = useSprite((state) => state.clips);
  const alignment = useSprite((state) => state.alignment);
  const activeClipId = useSprite((state) => state.preview.activeClipId);
  const setStep = useSprite((state) => state.setStep);
  const busy = useEditorFlow((state) => state.busy);
  const showGuides = useEditorFlow((state) => state.showGuides);
  const setShowGuides = useEditorFlow((state) => state.setShowGuides);

  const activeClip = clips.find((clip) => clip.id === activeClipId) ?? clips[0] ?? null;
  const cell = alignment.cell;
  const consistent =
    clips.length === 0 ||
    (cell !== null && clips.every((clip) => clip.frames.length > 0 && clip.frames.every((frame) => frame.width === cell.w && frame.height === cell.h)));
  const baselineY = cell ? cell.h - 1 - alignment.baselineOffset : null;
  const pivotPx = cell ? { x: cell.w * alignment.pivot.x, y: cell.h * alignment.pivot.y } : null;
  const visibleFeet = (activeClip?.footYs ?? []).filter((y) => y >= 0);
  const footSpread = visibleFeet.length > 0 ? Math.max(...visibleFeet) - Math.min(...visibleFeet) : null;
  const anchorHeight = anchor?.stats.bounds?.h ?? null;
  const locked = busy !== null;

  function setHorizontal(horizontal: HorizontalMode) {
    if (horizontal !== alignment.horizontal) void updateAlignmentSettings({ horizontal });
  }

  function setScaleReference(scaleReference: ScaleReference) {
    if (scaleReference !== alignment.scaleReference) void updateAlignmentSettings({ scaleReference });
  }

  function setIntSetting(key: 'padding' | 'baselineOffset', raw: string) {
    const parsed = Number(raw);
    if (!Number.isInteger(parsed) || parsed < 0 || parsed > 256) return;
    if (parsed !== alignment[key]) void updateAlignmentSettings({ [key]: parsed });
  }

  return (
    <section className="st-panel st-align-panel" aria-label="Shared alignment" data-testid="align-panel">
      <div className="st-sec-head">
        <span>SHARED ALIGNMENT</span>
        <span
          className={`st-chip ${cell && consistent ? 'ok' : ''}`}
          data-testid="align-cell-chip"
          data-consistent={consistent ? 'true' : 'false'}
        >
          {cell ? `${cell.w} × ${cell.h} px` : 'No clips aligned yet'}
        </span>
      </div>

      <p className="st-fine st-align-intro">
        Every clip in this project shares one multiple-of-16 cell and one bottom-centre pivot so preview, sheets and exports never jitter or mismatch.
      </p>

      <div className="st-align-controls">
        <div className="st-align-control">
          <span className="st-label">Horizontal anchor</span>
          <div className="st-seg" role="group" aria-label="Horizontal alignment" data-testid="align-horizontal">
            <button
              type="button"
              className={alignment.horizontal === 'box-center' ? 'active' : ''}
              data-testid="align-horizontal-box-center"
              aria-pressed={alignment.horizontal === 'box-center'}
              disabled={locked}
              onClick={() => setHorizontal('box-center')}
            >
              Box centre
            </button>
            <button
              type="button"
              className={alignment.horizontal === 'alpha-centroid' ? 'active' : ''}
              data-testid="align-horizontal-alpha-centroid"
              aria-pressed={alignment.horizontal === 'alpha-centroid'}
              disabled={locked}
              onClick={() => setHorizontal('alpha-centroid')}
            >
              Alpha centroid
            </button>
          </div>
        </div>

        <div className="st-align-control">
          <span className="st-label">Strip-wide scale</span>
          <div className="st-seg" role="group" aria-label="Scale reference" data-testid="align-scale">
            <button
              type="button"
              className={alignment.scaleReference === 'median' ? 'active' : ''}
              data-testid="align-scale-median"
              aria-pressed={alignment.scaleReference === 'median'}
              disabled={locked}
              onClick={() => setScaleReference('median')}
            >
              Median
            </button>
            <button
              type="button"
              className={alignment.scaleReference === 'max' ? 'active' : ''}
              data-testid="align-scale-max"
              aria-pressed={alignment.scaleReference === 'max'}
              disabled={locked}
              onClick={() => setScaleReference('max')}
            >
              Max
            </button>
            <button
              type="button"
              className={alignment.scaleReference === 'none' ? 'active' : ''}
              data-testid="align-scale-none"
              aria-pressed={alignment.scaleReference === 'none'}
              disabled={locked}
              onClick={() => setScaleReference('none')}
            >
              None (1×)
            </button>
          </div>
        </div>

        <div className="st-align-numbers">
          <label className="st-align-num-field">
            <span className="st-label">Padding (px)</span>
            <input
              className="st-input st-mono"
              type="number"
              min={0}
              max={256}
              step={1}
              data-testid="align-padding"
              disabled={locked}
              value={alignment.padding}
              onChange={(event) => setIntSetting('padding', event.target.value)}
            />
          </label>
          <label className="st-align-num-field">
            <span className="st-label">Baseline offset (px)</span>
            <input
              className="st-input st-mono"
              type="number"
              min={0}
              max={256}
              step={1}
              data-testid="align-baseline"
              disabled={locked}
              value={alignment.baselineOffset}
              onChange={(event) => setIntSetting('baselineOffset', event.target.value)}
            />
          </label>
        </div>
      </div>

      <div className="st-row st-align-bar">
        <label className="st-check">
          <input
            type="checkbox"
            checked={showGuides}
            data-testid="align-show-guides"
            onChange={(event) => setShowGuides(event.target.checked)}
          />
          <span>Show baseline &amp; centre guides</span>
        </label>
        {clips.length > 0 && (
          <div className="st-row">
            <button
              type="button"
              className="st-btn"
              data-testid="align-run"
              disabled={locked}
              onClick={() => void realignProjectClips()}
            >
              Re-align all clips
            </button>
            <button
              type="button"
              className="st-btn-accent"
              data-testid="align-to-preview"
              disabled={locked}
              onClick={() => {
                setStep('preview');
                document.documentElement.scrollTop = 0;
              }}
            >
              Preview animation
            </button>
          </div>
        )}
      </div>

      {busy === 'align' && (
        <div className="st-progress" role="status" data-testid="align-busy">
          <span className="st-spinner" aria-hidden="true" />
          Aligning {clips.length} {clips.length === 1 ? 'clip' : 'clips'} in the pipeline worker…
        </div>
      )}

      <dl className="st-meta st-align-meta" data-testid="align-metrics">
        <dt>Shared cell</dt>
        <dd className="st-mono" data-testid="align-cell-size">
          {cell ? `${cell.w} × ${cell.h} px (${clips.length} ${clips.length === 1 ? 'clip' : 'clips'})` : 'Pending first clip'}
        </dd>
        <dt>Pivot</dt>
        <dd className="st-mono" data-testid="align-pivot">
          ({alignment.pivot.x}, {alignment.pivot.y}) bottom-centre
          {pivotPx ? ` · ${pivotPx.x}, ${pivotPx.y} px` : ''}
        </dd>
        <dt>Anchor height</dt>
        <dd className="st-mono" data-testid="align-anchor-height">
          {anchorHeight !== null ? `${anchorHeight} px` : 'none'}
        </dd>
        {activeClip && (
          <>
            <dt>Active clip</dt>
            <dd className="st-mono" data-testid="align-clip-scale">
              {activeClip.name}
              {activeClip.scale !== undefined ? ` · scale ${activeClip.scale.toFixed(3)}×` : ''}
              {footSpread !== null ? ` · foot spread ${footSpread} px` : ''}
            </dd>
          </>
        )}
      </dl>

      {activeClip && activeClip.frames.length > 0 ? (
        <div className="st-align-frames-wrap">
          <div className="st-sec-head">
            <span>ALIGNED FRAMES · {activeClip.name.toUpperCase()}</span>
            <span className="st-hint">
              {activeClip.frames.length} {activeClip.frames.length === 1 ? 'frame' : 'frames'} · {activeClip.fps} fps
            </span>
          </div>
          <div className="st-align-frames" data-testid="align-frames" data-count={activeClip.frames.length}>
            {activeClip.frames.map((frame, index) => (
              <figure
                key={activeClip.frameAssetIds[index] ?? index}
                className="st-align-frame"
                data-testid={`align-frame-${index}`}
                data-width={frame.width}
                data-height={frame.height}
                data-hash={activeClip.frameHashes[index] ?? ''}
              >
                <div className="st-checker st-align-frame-art">
                  <div className="st-align-frame-inner">
                    <RgbaCanvas
                      image={frame}
                      label={`Aligned ${activeClip.name} frame ${index + 1}, ${frame.width} by ${frame.height} pixels`}
                      testId={`align-frame-canvas-${index}`}
                      className="st-align-frame-canvas"
                    />
                    {showGuides && baselineY !== null && (
                      <svg
                        className="st-align-guides"
                        viewBox={`0 0 ${frame.width} ${frame.height}`}
                        preserveAspectRatio="none"
                        aria-hidden="true"
                      >
                        <line x1={frame.width / 2} y1={0} x2={frame.width / 2} y2={frame.height} vectorEffect="non-scaling-stroke" className="st-guide-pivot" />
                        <line x1={0} y1={baselineY + 0.5} x2={frame.width} y2={baselineY + 0.5} vectorEffect="non-scaling-stroke" className="st-guide-baseline" />
                      </svg>
                    )}
                  </div>
                </div>
                <figcaption className="st-mono st-fine">
                  #{index + 1} · {frame.width}×{frame.height}
                  {activeClip.footYs?.[index] !== undefined && activeClip.footYs[index]! >= 0 ? ` · y=${activeClip.footYs[index]}` : ''}
                </figcaption>
              </figure>
            ))}
          </div>
        </div>
      ) : (
        <p className="st-anchor-empty st-align-empty" data-testid="align-empty">
          Create a clip on the left to align its frames onto one shared cell. Every clip you add shares that cell for preview and exports.
        </p>
      )}
    </section>
  );
}
