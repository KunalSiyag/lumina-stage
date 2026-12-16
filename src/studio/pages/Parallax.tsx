import { useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import { registerAutomation } from '../automation';
import { PageHeader } from '../components/PageHeader';
import { RangeInput } from '../components/RangeInput';
import { parallaxSnapshot } from '../parallax/parallaxAutomation';
import { BAND_CHOICES, MAX_FEATHER, useParallax } from '../parallax/parallaxStore';
import { ParallaxRenderer } from '../parallax/ParallaxRenderer';
import '../parallax/parallax.css';

function zText(value: number): string {
  return value.toFixed(2);
}

/**
 * The Parallax Diorama: one bundled meadow scene plus the five shipped stage sets, split locally
 * into depth-band layers by the shared pipeline worker, then drawn as a WebGL2 multi-plane viewer
 * whose layers slide at different rates under the pointer. No key, no generation calls.
 */
export function ParallaxPage() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<ParallaxRenderer | null>(null);
  const [webglError, setWebglError] = useState<string | null>(null);

  const status = useParallax((state) => state.status);
  const error = useParallax((state) => state.error);
  const scenesStatus = useParallax((state) => state.scenesStatus);
  const scenesError = useParallax((state) => state.scenesError);
  const scenes = useParallax((state) => state.scenes);
  const sceneId = useParallax((state) => state.sceneId);
  const bands = useParallax((state) => state.bands);
  const feather = useParallax((state) => state.feather);
  const layers = useParallax((state) => state.layers);
  const sourceWidth = useParallax((state) => state.sourceWidth);
  const sourceHeight = useParallax((state) => state.sourceHeight);
  const splitMs = useParallax((state) => state.splitMs);
  const pointer = useParallax((state) => state.pointer);
  const rendererInfo = useParallax((state) => state.renderer);
  const scene = scenes.find((entry) => entry.id === sceneId) ?? null;
  const nonempty = layers.filter((layer) => layer.coverage > 0).length;

  useEffect(() => registerAutomation('parallax', parallaxSnapshot), []);

  useEffect(() => {
    if (useParallax.getState().scenesStatus === 'idle') void useParallax.getState().loadScenes();
  }, []);

  // The viewer opens once the canvas exists and re-opens after an error state unmounted it; the
  // canvas itself must be present from the first paint or this effect would find no node.
  const viewerActive = status !== 'error';
  useEffect(() => {
    if (!viewerActive || !canvasRef.current) return undefined;
    let active = true;
    let observer: ResizeObserver | null = null;
    try {
      const renderer = new ParallaxRenderer(canvasRef.current);
      rendererRef.current = renderer;
      renderer.setLayers(useParallax.getState().layers);
      renderer.setPointer(useParallax.getState().pointer);
      const info = renderer.info();
      useParallax.getState().setRenderer({ available: true, ...info, running: true });
      renderer.start();
      observer = new ResizeObserver(() => {
        renderer.resize();
        const updated = renderer.info();
        useParallax.getState().setRenderer({ canvasWidth: updated.canvasWidth, canvasHeight: updated.canvasHeight });
      });
      observer.observe(canvasRef.current);
    } catch (cause) {
      // The local split below still works; only the viewer is missing.
      const message = cause instanceof Error ? cause.message : String(cause);
      queueMicrotask(() => {
        if (active) setWebglError(message);
      });
      useParallax.getState().setRenderer({ available: false, running: false });
    }
    return () => {
      active = false;
      observer?.disconnect();
      rendererRef.current?.dispose();
      rendererRef.current = null;
      useParallax.getState().setRenderer({ available: false, running: false });
    };
  }, [viewerActive]);

  useEffect(() => {
    rendererRef.current?.setLayers(layers);
  }, [layers]);

  useEffect(() => {
    rendererRef.current?.setPointer(pointer);
  }, [pointer]);

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    useParallax
      .getState()
      .setPointer(((event.clientX - rect.left) / rect.width) * 2 - 1, ((event.clientY - rect.top) / rect.height) * 2 - 1, true);
  };

  const onPointerLeave = () => {
    useParallax.getState().setPointer(0, 0, false);
  };

  const aspect = sourceWidth && sourceHeight ? `${sourceWidth} / ${sourceHeight}` : '16 / 9';
  const busy = status === 'loading' || status === 'splitting';

  return (
    <div className="st-parallax" data-testid="page-parallax">
      <PageHeader
        crumb
        kicker="EXPERIMENT 04 · DEPTH LAYERS"
        heading="Parallax Diorama"
        lead="Split a scene into depth layers with its depth map, then look around inside it: nearer planes swing further than far ones as the pointer moves. Everything runs locally, no key needed."
      />

      <div className="st-parallax-workspace">
        <div className="st-parallax-main">
          <section
            className="st-panel"
            aria-label="Scene and viewer"
            data-testid="parallax-status"
            data-status={status}
            data-scene-id={sceneId ?? ''}
            data-source-width={sourceWidth ?? ''}
            data-source-height={sourceHeight ?? ''}
            data-layer-count={String(layers.length)}
            data-nonempty-layers={String(nonempty)}
          >
            <div className="st-parallax-labels st-mono">
              <span>
                SCENE <strong data-testid="parallax-scene-name">{scene?.name ?? '—'}</strong>
              </span>
              <span>
                SOURCE{' '}
                <strong data-testid="parallax-scene-dims">
                  {sourceWidth && sourceHeight ? `${sourceWidth}×${sourceHeight}` : '—'}
                </strong>
              </span>
              <span>
                DEPTH <strong>{scene ? `${scene.depthMode.toUpperCase()} · ${zText(scene.zMin)}→${zText(scene.zMax)}` : '—'}</strong>
              </span>
              <span className={`st-parallax-chip${busy ? ' splitting' : ''}`} data-testid="parallax-chip">
                {busy ? 'SPLITTING LOCALLY…' : layers.length > 0 ? 'SPLIT LOCALLY · NO KEY' : ''}
              </span>
            </div>

            <div className="st-parallax-scenes" role="group" aria-label="Scene" data-testid="parallax-scene" data-count={String(scenes.length)}>
              {scenesStatus === 'loading' && <span className="st-fine">Listing the scenes…</span>}
              {scenes.map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  className={`st-parallax-scene${entry.id === sceneId ? ' active' : ''}`}
                  aria-pressed={entry.id === sceneId}
                  data-testid={`parallax-scene-${entry.id}`}
                  data-source={entry.source}
                  onClick={() => void useParallax.getState().loadScene(entry.id)}
                >
                  {entry.name}
                  <span className="st-parallax-scene-kind">{entry.source === 'sample' ? 'SAMPLE' : 'STAGE'}</span>
                </button>
              ))}
            </div>

            {scenesError && (
              <div className="st-banner error" role="alert" data-testid="parallax-scenes-error">
                <p>{scenesError}</p>
                <button type="button" className="st-btn" data-testid="parallax-scenes-retry" onClick={() => void useParallax.getState().loadScenes(true)}>
                  List the stage scenes again
                </button>
              </div>
            )}

            {status === 'error' ? (
              <div className="st-banner error" role="alert" data-testid="parallax-error">
                <p>{error}</p>
                <button type="button" className="st-btn" data-testid="parallax-retry" onClick={() => void useParallax.getState().loadScene(sceneId ?? scenes[0]?.id ?? '')}>
                  Load the scene again
                </button>
              </div>
            ) : (
              <div
                className="st-parallax-stage"
                data-testid="parallax-stage"
                style={{ aspectRatio: aspect } as CSSProperties}
                onPointerMove={onPointerMove}
                onPointerLeave={onPointerLeave}
              >
                <canvas ref={canvasRef} data-testid="parallax-view" aria-label="Parallax diorama viewer" role="img" />
                {(webglError || busy || layers.length === 0) && (
                  <div className="st-parallax-overlay" data-testid="parallax-stage-overlay">
                    {webglError ? (
                      <p data-testid="parallax-webgl-missing">{webglError} The layers below are still split locally; only the interactive viewer needs WebGL2.</p>
                    ) : busy ? (
                      <p data-testid="parallax-busy">Splitting the scene locally…</p>
                    ) : (
                      <p data-testid="parallax-empty">Choosing a scene splits it into depth layers here.</p>
                    )}
                  </div>
                )}
                <p className="st-parallax-stage-hint st-mono">MOVE THE POINTER · NEAR LAYERS SWING FURTHER</p>
              </div>
            )}

            <p className="st-parallax-renderer-row st-mono" data-testid="parallax-renderer" data-available={String(rendererInfo.available)}>
              {rendererInfo.available ? (
                <>
                  <span>
                    VIEWER <strong>{rendererInfo.api?.toUpperCase()}</strong>
                  </span>
                  <span>
                    RENDERER <strong data-testid="parallax-renderer-string">{rendererInfo.renderer}</strong>
                  </span>
                  <span>
                    CANVAS <strong>{rendererInfo.canvasWidth}×{rendererInfo.canvasHeight}</strong>
                  </span>
                </>
              ) : (
                <span>
                  VIEWER <strong>WEBGL2 UNAVAILABLE</strong>
                </span>
              )}
            </p>
          </section>

          <section className="st-panel" aria-label="Depth layers" data-testid="parallax-layers-panel">
            <div className="st-parallax-labels st-mono">
              <span>
                LAYERS <strong data-testid="parallax-layer-count">{String(layers.length)}</strong>
              </span>
              <span>
                NONEMPTY <strong data-testid="parallax-nonempty">{String(nonempty)}</strong>
              </span>
              <span>
                SPLIT <strong>{splitMs !== null ? `${Math.max(1, Math.round(splitMs))} MS` : '—'}</strong>
              </span>
            </div>

            <div className="st-parallax-controls">
              <span className="st-parallax-controls-label st-mono">BANDS</span>
              <div className="st-seg" role="group" aria-label="Depth band count" data-testid="parallax-bands">
                {BAND_CHOICES.map((choice) => (
                  <button
                    key={choice}
                    type="button"
                    className={choice === bands ? 'active' : ''}
                    aria-pressed={choice === bands}
                    data-testid={`parallax-bands-${choice}`}
                    onClick={() => useParallax.getState().setBands(choice)}
                  >
                    {choice}
                  </button>
                ))}
              </div>
              <span className="st-parallax-controls-label st-mono">FEATHER</span>
              <div className="st-parallax-feather-row">
                <RangeInput
                  value={feather}
                  min={0}
                  max={MAX_FEATHER}
                  step={1}
                  label="Band boundary feather in pixels"
                  testId="parallax-feather"
                  onValueChange={(value) => useParallax.getState().setFeather(value)}
                />
                <output className="st-mono" data-testid="parallax-feather-value">
                  {feather}px
                </output>
              </div>
            </div>

            <div className="st-parallax-layer-list" data-testid="parallax-layers" data-count={String(layers.length)}>
              {layers.map((layer, index) => (
                <div
                  key={layer.index}
                  className={`st-parallax-layer${layer.visible ? '' : ' hidden-layer'}`}
                  data-testid={`parallax-layer-${layer.index}`}
                  data-index={String(layer.index)}
                  data-near={String(layer.near)}
                  data-far={String(layer.far)}
                  data-coverage={String(layer.coverage)}
                  data-visible={String(layer.visible)}
                >
                  <span className="st-parallax-layer-index">
                    {index === 0 ? 'NEAR' : index === layers.length - 1 ? 'FAR' : `L${layer.index}`}
                  </span>
                  <span className="st-parallax-layer-z">
                    {zText(layer.near)} <span>→</span> {zText(layer.far)}
                  </span>
                  <div className="st-parallax-layer-coverage">
                    <div className="st-parallax-meter" aria-hidden="true">
                      <span style={{ width: `${Math.min(100, layer.coverage * 100)}%` } as CSSProperties} />
                    </div>
                    <span className="st-parallax-meter-count" data-testid={`parallax-layer-${layer.index}-coverage`}>
                      {(layer.coverage * 100).toFixed(1)}% of pixels
                    </span>
                  </div>
                  <div className="st-parallax-layer-visibility">
                    <button
                      type="button"
                      className="st-btn"
                      aria-pressed={layer.visible}
                      data-testid={`parallax-layer-${layer.index}-visible`}
                      onClick={() => useParallax.getState().toggleLayer(layer.index)}
                    >
                      {layer.visible ? 'Hide' : 'Show'}
                    </button>
                  </div>
                </div>
              ))}
              {layers.length === 0 && (
                <p className="st-fine st-parallax-note" data-testid="parallax-layers-empty">
                  No layers yet — the split runs as soon as a scene loads.
                </p>
              )}
            </div>
          </section>
        </div>

        <aside className="st-parallax-side">
          <section className="st-panel st-pad" aria-label="How the diorama works" data-testid="parallax-guide">
            <div className="st-sec-head">
              <span>HOW IT WORKS</span>
            </div>
            <dl className="st-parallax-keys">
              <dt>DEPTH SPLIT</dt>
              <dd>The scene's own depth map is decoded on its manifest scale and cut into equal near-to-far bands with feathered boundaries.</dd>
              <dt>PARALLAX</dt>
              <dd>Each band becomes a plane; the nearer the band, the further it slides as the pointer moves, like a camera panning across the scene.</dd>
              <dt>NEUTRAL</dt>
              <dd>Centre the pointer (or leave the canvas) and every plane returns to its resting place.</dd>
              <dt>SOURCE</dt>
              <dd>The meadow sample ships in the app; the five stage scenes are the cinema stage's own sets, read-only.</dd>
            </dl>
            <p className="st-fine st-parallax-note">
              No key, no generation: the split is pure local pixel work in the pipeline worker. Native model-generated layer
              decomposition needs a paid key and is deferred.
            </p>
          </section>
        </aside>
      </div>
    </div>
  );
}
