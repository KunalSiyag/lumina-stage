import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type PointerEvent } from 'react';
import { CINEMA_RIGS } from '../../rigs.js';
import type { RgbaImage } from '../../shared/image/rgba';
import { registerAutomation } from '../automation';
import { PageHeader } from '../components/PageHeader';
import { ProjectChooser, type ProjectChooserSelection } from '../components/ProjectChooser';
import { RgbaCanvas } from '../components/RgbaCanvas';
import type { ChosenSpriteProject } from '../library/types';
import { sampleUrl } from '../samples/manifest';
import { pipelineClient } from '../sprite/pipeline';
import { requestNormalMap } from '../relight/normalGeneration';
import { NormalGeneratePanel } from '../relight/NormalGeneratePanel';
import {
  convertPaintedNormal,
  inflateSpriteNormal,
  normalCacheKey,
  PaintedNormals,
  type NormalOrigin,
  type RawNormalEntry,
  type SpriteRef,
} from '../relight/normalMaps';
import { RelightScene } from '../relight/RelightScene';
import {
  relightSnapshot,
  spriteOptions,
  useRelight,
  type RawNormalInfo,
  type RelightSpriteMeta,
  type RelightSpriteOption,
} from '../relight/relightStore';
import { RIG_IDS, type CinemaRigId } from '../relight/rig';
import '../relight/relight.css';

interface NormalResult {
  image: RgbaImage;
  hash: string;
  origin: NormalOrigin | null;
  raw: RawNormalInfo | null;
}

const ORIGIN_TEXT: Record<NormalOrigin, string> = {
  sample: 'Sample NB3 map',
  upload: 'Imported map',
  generated: 'Generated with NB3',
};

function toSpriteMeta(option: RelightSpriteOption): RelightSpriteMeta {
  return {
    key: option.key,
    label: option.label,
    kind: option.kind,
    sampleId: option.sampleId,
    width: option.width,
    height: option.height,
    hash: option.hash,
    clipId: option.clipId,
    clipName: option.clipName,
    frameIndex: option.frameIndex,
    frameCount: option.frameCount,
  };
}

interface ClipFrames {
  clipId: string;
  clipName: string;
  frames: RelightSpriteOption[];
}

function groupFrames(options: RelightSpriteOption[]): ClipFrames[] {
  const groups: ClipFrames[] = [];
  for (const option of options) {
    if (option.kind !== 'frame' || option.clipId === null) continue;
    let group = groups.find((candidate) => candidate.clipId === option.clipId);
    if (!group) {
      group = { clipId: option.clipId, clipName: option.clipName ?? '', frames: [] };
      groups.push(group);
    }
    group.frames.push(option);
  }
  return groups;
}

export function RelightPage() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const sceneRef = useRef<RelightScene | null>(null);
  const normalCache = useRef(new Map<string, NormalResult>());
  const painted = useRef(new PaintedNormals());
  const normalOperation = useRef(0);
  /** Bumped whenever a project is (re)chosen, which empties every map held for the previous choice. */
  const projectSession = useRef(0);
  const mounted = useRef(true);
  const [chosenProject, setChosenProject] = useState<ChosenSpriteProject | null>(null);
  const [normalResult, setNormalResult] = useState<(NormalResult & { key: string }) | null>(null);
  const [rawRevision, setRawRevision] = useState(0);
  const [rendererError, setRendererError] = useState<string | null>(null);
  const project = useRelight((state) => state.project);
  const sprite = useRelight((state) => state.sprite);
  const lights = useRelight((state) => state.lights);
  const ambient = useRelight((state) => state.ambient);
  const preset = useRelight((state) => state.preset);
  const selectedLightIndex = useRelight((state) => state.selectedLightIndex);
  const normalSource = useRelight((state) => state.normalSource);
  const normalStatus = useRelight((state) => state.normalStatus);
  const normalError = useRelight((state) => state.normalError);
  const normalHash = useRelight((state) => state.normalHash);
  const normalOrigin = useRelight((state) => state.normalOrigin);
  const normalRaw = useRelight((state) => state.normalRaw);
  const flipGreen = useRelight((state) => state.flipGreen);
  const applyPreset = useRelight((state) => state.applyPreset);
  const options = useMemo(() => (chosenProject ? spriteOptions(chosenProject) : []), [chosenProject]);
  const selectedOption = options.find((option) => option.key === sprite?.key) ?? null;
  const sourceOptions = options.filter((option) => option.kind !== 'frame');
  const clipFrames = useMemo(() => groupFrames(options), [options]);
  const frameTotal = clipFrames.reduce((total, clip) => total + clip.frames.length, 0);
  const expectedNormalKey = project && sprite
    ? normalCacheKey({ projectId: project.id, spriteId: sprite.key, source: normalSource, flipGreen })
    : null;
  const normalImage = normalResult?.key === expectedNormalKey ? normalResult.image : null;
  const chooserSelection: ProjectChooserSelection = project
    ? project.source === 'sample'
      ? { source: 'sample' }
      : { source: 'saved', projectId: project.id }
    : null;

  useEffect(() => registerAutomation('relight', relightSnapshot), []);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      useRelight.getState().clearProject();
    };
  }, []);

  useEffect(() => {
    if (!canvasRef.current) return;
    let active = true;
    let scene: RelightScene;
    try {
      scene = new RelightScene(canvasRef.current);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      queueMicrotask(() => {
        if (active) setRendererError(message);
      });
      return () => {
        active = false;
      };
    }
    sceneRef.current = scene;
    scene.setLighting(useRelight.getState());
    scene.start();
    const observer = new ResizeObserver(() => scene.resize());
    observer.observe(canvasRef.current);
    return () => {
      active = false;
      observer.disconnect();
      scene.dispose();
      sceneRef.current = null;
    };
  }, [chosenProject]);

  useEffect(() => {
    sceneRef.current?.setLighting({ preset, ambient, lights });
  }, [preset, ambient, lights]);

  useEffect(() => {
    if (selectedOption && normalImage) sceneRef.current?.setSprite(selectedOption.image, normalImage);
  }, [selectedOption, normalImage]);

  useEffect(() => {
    const currentProject = project;
    const currentSprite = sprite;
    if (!chosenProject || !currentProject || !selectedOption || !currentSprite) return;
    const operation = ++normalOperation.current;
    const client = pipelineClient();
    const key = normalCacheKey({
      projectId: currentProject.id,
      spriteId: currentSprite.key,
      source: normalSource,
      flipGreen,
    });
    useRelight.getState().setNormalState({ normalStatus: 'loading', normalHash: null, normalError: null });

    const load = async (): Promise<NormalResult> => {
      const cached = normalCache.current.get(key);
      if (cached) return cached;
      let result: NormalResult;
      if (normalSource === 'fallback') {
        result = { ...(await inflateSpriteNormal(client, selectedOption.image, flipGreen)), origin: null, raw: null };
      } else {
        const ref: SpriteRef = { projectId: currentProject.id, spriteId: currentSprite.key };
        let raw: RawNormalEntry | undefined = painted.current.get(ref);
        if (!raw && currentSprite.sampleId === 'fox-anchor') {
          const response = await globalThis.fetch(sampleUrl('fox-normal.png'));
          if (!response.ok) throw new Error(`The sample normal map answered HTTP ${response.status}.`);
          const decoded = await client.call('decode', { bytes: new Uint8Array(await response.arrayBuffer()) });
          if (normalOperation.current === operation) painted.current.fillSample(ref, decoded.image);
          raw = painted.current.get(ref) ?? { image: decoded.image, origin: 'sample' };
        }
        if (!raw) {
          throw new Error('Import an NB3-painted normal map for this sprite, generate one, or choose Local inflation.');
        }
        const converted = await convertPaintedNormal(client, raw.image, selectedOption.image, flipGreen);
        result = {
          ...converted,
          origin: raw.origin,
          raw: {
            width: raw.image.width,
            height: raw.image.height,
            resampled: raw.image.width !== selectedOption.image.width || raw.image.height !== selectedOption.image.height,
          },
        };
      }
      if (normalOperation.current === operation) normalCache.current.set(key, result);
      return result;
    };

    void load()
      .then((result) => {
        if (normalOperation.current !== operation) return;
        setNormalResult({ ...result, key });
        useRelight.getState().setNormalState({
          normalStatus: 'ready',
          normalHash: result.hash,
          normalError: null,
          normalOrigin: result.origin,
          normalRaw: result.raw,
        });
      })
      .catch((error: unknown) => {
        if (normalOperation.current !== operation) return;
        useRelight.getState().setNormalState({
          normalStatus: 'error',
          normalHash: null,
          normalError: error instanceof Error ? error.message : String(error),
        });
      });

    return () => {
      normalOperation.current += 1;
    };
  }, [chosenProject, project, sprite, selectedOption, normalSource, flipGreen, rawRevision]);

  const selectProject = useCallback((selected: ChosenSpriteProject) => {
    const nextOptions = spriteOptions(selected);
    const first = nextOptions[0];
    if (!first) return;
    normalOperation.current += 1;
    projectSession.current += 1;
    normalCache.current.clear();
    painted.current.clear();
    setNormalResult(null);
    setChosenProject(selected);
    useRelight.getState().setProject(selected, toSpriteMeta(first));
  }, []);

  function selectSprite(key: string) {
    const next = options.find((option) => option.key === key);
    if (!next) return;
    const state = useRelight.getState();
    state.setSprite(toSpriteMeta(next));
    // A clip frame has no bundled painted map, so it opens on the local map unless one was imported or generated for it.
    if (next.kind === 'frame' && state.normalSource === 'painted' && state.project) {
      if (!painted.current.get({ projectId: state.project.id, spriteId: next.key })) state.setNormalSource('fallback');
    }
  }

  /**
   * Installs a new painted map for one sprite. Only when that sprite is still on screen does the view switch to
   * it; otherwise the map waits for the user to come back, and the current selection is left alone.
   */
  function replacePainted(ref: SpriteRef, entry: RawNormalEntry) {
    painted.current.replace(ref, entry, normalCache.current);
    const state = useRelight.getState();
    if (state.project?.id !== ref.projectId || state.sprite?.key !== ref.spriteId) return;
    // Synchronously retire any conversion of the old map so it cannot write back before the effect reruns.
    normalOperation.current += 1;
    state.setNormalSource('painted');
    setRawRevision((value) => value + 1);
  }

  async function importNormal(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || !project || !sprite) return;
    const ref: SpriteRef = { projectId: project.id, spriteId: sprite.key };
    const session = projectSession.current;
    const operation = ++normalOperation.current;
    useRelight.getState().setNormalState({ normalStatus: 'loading', normalHash: null, normalError: null });
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const decoded = await pipelineClient().call('decode', { bytes }, [bytes.buffer]);
      if (normalOperation.current !== operation || projectSession.current !== session) return;
      replacePainted(ref, { image: decoded.image, origin: 'upload' });
    } catch (error) {
      if (normalOperation.current !== operation) return;
      useRelight.getState().setNormalState({
        normalStatus: 'error',
        normalHash: null,
        normalError: error instanceof Error ? error.message : String(error),
      });
    }
  }

  async function generateNormal() {
    if (!project || !sprite || !selectedOption) return;
    const ref: SpriteRef = { projectId: project.id, spriteId: sprite.key };
    const session = projectSession.current;
    const version = painted.current.version(ref);
    const target = { projectId: project.id, spriteKey: sprite.key, label: sprite.label, kind: sprite.kind };
    const returned = await requestNormalMap(target, selectedOption.image);
    if (!returned) return;
    const settle = useRelight.getState().setGeneration;
    if (!mounted.current || projectSession.current !== session) {
      settle({
        status: 'discarded',
        notice: `The map for ${target.label} arrived after the project was chosen again, so it was not applied. The call is still on the ledger.`,
      });
      return;
    }
    if (painted.current.version(ref) !== version) {
      settle({
        status: 'discarded',
        notice: `A map was imported for ${target.label} while Google was working, so the imported map was kept and the generated one was not applied.`,
      });
      return;
    }
    replacePainted(ref, { image: returned.image, origin: 'generated' });
    settle({
      status: 'succeeded',
      notice: `Generated map applied to ${target.label} (${returned.image.width}×${returned.image.height}, converted at the sprite's size).`,
    });
  }

  function pointerDown(event: PointerEvent<HTMLCanvasElement>) {
    const scene = sceneRef.current;
    if (!scene || !normalImage) return;
    const index = scene.hitLight(event.clientX, event.clientY);
    if (index < 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    const position = scene.worldFromPointer(event.clientX, event.clientY, index);
    useRelight.getState().selectLight(index);
    useRelight.getState().dragLight(index, position, { clientX: event.clientX, clientY: event.clientY, world: position });
  }

  function pointerMove(event: PointerEvent<HTMLCanvasElement>) {
    const scene = sceneRef.current;
    const state = useRelight.getState();
    if (!scene || !state.dragging) return;
    const position = scene.worldFromPointer(event.clientX, event.clientY, state.selectedLightIndex);
    state.dragLight(state.selectedLightIndex, position, { clientX: event.clientX, clientY: event.clientY, world: position });
  }

  function pointerUp(event: PointerEvent<HTMLCanvasElement>) {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    useRelight.getState().endDrag();
  }

  return (
    <div className="st-relight" data-testid="page-relight">
      <PageHeader
        crumb
        kicker="EXPERIMENT 01 · NORMAL-MAPPED 2D"
        heading="Relightable Sprites"
        lead="Move real Three.js lights across a fixed sprite. Use an NB3-painted normal map or derive one locally, then switch between the six cinema rigs."
      />

      <ProjectChooser selected={chooserSelection} onSelect={selectProject} testIdPrefix="relight-chooser" />

      {chosenProject && sprite && (
        <div className="st-relight-workspace">
          <section className="st-panel st-relight-stage" aria-label="Interactive relighting preview">
            <div className="st-sec-head st-relight-stage-head">
              <span>
                LIVE LIGHTING · <strong className="st-relight-selected" data-testid="relight-selected-label" data-kind={sprite.kind}>
                  {sprite.kind === 'frame' ? `${sprite.clipName} · frame ${(sprite.frameIndex ?? 0) + 1}/${sprite.frameCount}` : sprite.label}
                </strong>
              </span>
              <span className="st-hint">Drag a glowing handle · camera and sprite stay fixed</span>
            </div>
            <div className="st-relight-canvas-wrap">
              <canvas
                ref={canvasRef}
                className="st-relight-canvas"
                data-testid="relight-canvas"
                data-preset={preset}
                data-light-count={lights.length}
                aria-label="Normal-mapped sprite preview with draggable lights"
                onPointerDown={pointerDown}
                onPointerMove={pointerMove}
                onPointerUp={pointerUp}
                onPointerCancel={pointerUp}
              />
              {normalStatus === 'loading' && <div className="st-relight-loading st-mono">BUILDING NORMAL MAP…</div>}
              {rendererError && <div className="st-banner error" role="alert">{rendererError}</div>}
            </div>
            <div className="st-relight-readout st-mono" data-testid="relight-light-readout">
              <span>{lights[selectedLightIndex]?.name ?? 'No light'}</span>
              <span>
                {lights[selectedLightIndex]
                  ? lights[selectedLightIndex]!.position.map((value) => value.toFixed(2)).join(' · ')
                  : '—'}
              </span>
            </div>
            <div className="st-relight-frames" data-testid="relight-frames" data-count={frameTotal}>
              <div className="st-sec-head">
                <span>CLIP FRAMES</span>
                <span className="st-hint">
                  {clipFrames.length} {clipFrames.length === 1 ? 'clip' : 'clips'} · {frameTotal} {frameTotal === 1 ? 'frame' : 'frames'}
                </span>
              </div>
              {clipFrames.length === 0 ? (
                <p className="st-fine">This project has no aligned clip frames yet.</p>
              ) : (
                clipFrames.map((clip, clipIndex) => (
                  <div className="st-relight-frame-row" key={clip.clipId} data-testid={`relight-frame-clip-${clipIndex}`} data-clip-name={clip.clipName}>
                    <span className="st-relight-frame-clip">{clip.clipName}</span>
                    <div className="st-relight-frame-list">
                      {clip.frames.map((frame) => {
                        const isSelected = frame.key === sprite.key;
                        return (
                          <button
                            key={frame.key}
                            type="button"
                            className={`st-relight-frame${isSelected ? ' active' : ''}`}
                            aria-pressed={isSelected}
                            aria-label={frame.label}
                            title={frame.label}
                            data-testid={`relight-frame-${clipIndex}-${frame.frameIndex}`}
                            data-clip-id={clip.clipId}
                            data-clip-name={clip.clipName}
                            data-frame-index={frame.frameIndex ?? 0}
                            data-selected={isSelected ? 'true' : 'false'}
                            onClick={() => selectSprite(frame.key)}
                          >
                            <span className="st-checker st-relight-frame-thumb">
                              <RgbaCanvas image={frame.image} label={frame.label} />
                            </span>
                            <span className="st-mono">{(frame.frameIndex ?? 0) + 1}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))
              )}
              <p className="st-fine st-relight-frame-note">
                A frame starts on the local map. Import or generate a painted map for it to compare.
              </p>
            </div>
          </section>

          <aside className="st-relight-controls">
            <section className="st-panel st-pad">
              <div className="st-sec-head"><span>CINEMA RIG</span><span className="st-hint">6 presets</span></div>
              <div className="st-relight-rigs" data-testid="relight-presets">
                {RIG_IDS.map((id: CinemaRigId) => (
                  <button
                    key={id}
                    type="button"
                    className={`st-relight-rig${preset === id ? ' active' : ''}`}
                    aria-pressed={preset === id}
                    data-testid={`relight-preset-${id}`}
                    onClick={() => applyPreset(id)}
                  >
                    <span>{CINEMA_RIGS[id].name}</span>
                    <small>{CINEMA_RIGS[id].lights.length} lights · ambient {CINEMA_RIGS[id].ambient.toFixed(2)}</small>
                  </button>
                ))}
              </div>
              <p className="st-fine st-relight-mapping">
                Mapping: x/y = rig posNorm × 4; z = 2 + posNorm.z × 4. Exposure stays 1.15.
              </p>
            </section>

            <section className="st-panel st-pad">
              <div className="st-sec-head"><span>SPRITE & NORMALS</span><span className="st-dot" data-on={normalStatus === 'ready'} /></div>
              <label className="st-label" htmlFor="relight-sprite">Sprite, strip or frame</label>
              <select
                id="relight-sprite"
                className="st-input"
                value={sprite.key}
                data-testid="relight-sprite-select"
                onChange={(event) => selectSprite(event.target.value)}
              >
                <optgroup label="Source images">
                  {sourceOptions.map((option) => <option key={option.key} value={option.key}>{option.label}</option>)}
                </optgroup>
                {clipFrames.map((clip) => (
                  <optgroup key={clip.clipId} label={`Clip · ${clip.clipName}`}>
                    {clip.frames.map((option) => <option key={option.key} value={option.key}>{option.label}</option>)}
                  </optgroup>
                ))}
              </select>

              <div className="st-seg st-relight-normal-seg" aria-label="Normal map source">
                <button
                  type="button"
                  className={normalSource === 'painted' ? 'active' : ''}
                  data-testid="relight-normal-painted"
                  onClick={() => useRelight.getState().setNormalSource('painted')}
                >
                  NB3 painted
                </button>
                <button
                  type="button"
                  className={normalSource === 'fallback' ? 'active' : ''}
                  data-testid="relight-normal-fallback"
                  onClick={() => useRelight.getState().setNormalSource('fallback')}
                >
                  Local inflation
                </button>
              </div>

              <label className="st-btn st-relight-upload" data-testid="relight-normal-upload-label">
                Import normal for selected sprite
                <input type="file" accept="image/*" data-testid="relight-normal-upload" onChange={(event) => void importNormal(event)} />
              </label>
              <label className="st-relight-toggle">
                <input
                  type="checkbox"
                  checked={flipGreen}
                  data-testid="relight-flip-green"
                  onChange={(event) => useRelight.getState().setFlipGreen(event.target.checked)}
                />
                <span>Flip green · DirectX Y−</span>
              </label>

              {normalStatus === 'error' && <p className="st-banner error" role="alert" data-testid="relight-normal-error">{normalError}</p>}
              {normalStatus === 'ready' && (
                <p className="st-notice ok" data-testid="relight-normal-ready" data-origin={normalOrigin ?? 'fallback'}>
                  {normalSource === 'painted'
                    ? `${normalOrigin ? ORIGIN_TEXT[normalOrigin] : 'Painted map'} · converted + alpha masked`
                    : 'Deterministic local map'} · {normalHash?.slice(0, 12)}
                  {normalRaw?.resampled && (
                    <span className="st-fine" data-testid="relight-normal-resampled">
                      {' '}· resampled from {normalRaw.width}×{normalRaw.height}
                    </span>
                  )}
                </p>
              )}
              {normalImage && (
                <div className="st-relight-normal-preview">
                  <RgbaCanvas image={normalImage} label="Converted normal map" testId="relight-normal-map" />
                </div>
              )}
            </section>

            <NormalGeneratePanel
              projectId={chosenProject.id}
              sprite={sprite}
              hasMap={normalImage !== null}
              onGenerate={() => void generateNormal()}
              onUseFallback={() => useRelight.getState().setNormalSource('fallback')}
            />

            <section className="st-panel st-pad">
              <div className="st-sec-head"><span>LIGHTS IN THIS RIG</span><span>{lights.length}</span></div>
              <div className="st-relight-light-list">
                {lights.map((light, index) => (
                  <button
                    type="button"
                    key={`${preset}:${light.name}`}
                    className={selectedLightIndex === index ? 'active' : ''}
                    data-testid={`relight-light-select-${index}`}
                    onClick={() => useRelight.getState().selectLight(index)}
                  >
                    <span className="st-relight-light-dot" style={{ background: light.resolvedColor }} />
                    <span>{light.name}</span>
                    <small>{light.intensity.toFixed(2)}</small>
                  </button>
                ))}
              </div>
            </section>
          </aside>
        </div>
      )}
    </div>
  );
}
