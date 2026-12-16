import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ArenaEngine, canvasFramePainter } from '../arena/ArenaEngine';
import { arenaSnapshot, setActiveArenaEngine, useArena } from '../arena/arenaStore';
import type { ArenaRoleName } from '../arena/character';
import { registerAutomation } from '../automation';
import { PageHeader } from '../components/PageHeader';
import { ProjectChooser, type ProjectChooserSelection } from '../components/ProjectChooser';
import '../arena/arena.css';

const ROLE_ORDER: readonly ArenaRoleName[] = ['idle', 'run', 'jump'];

function isEditable(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT';
}

function createEngine(): ArenaEngine {
  const dpr = typeof window === 'undefined' ? 1 : Math.min(2, Math.max(1, window.devicePixelRatio || 1));
  return new ArenaEngine({ painter: canvasFramePainter, dpr });
}

export function ArenaPage() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [engine] = useState(createEngine);
  const status = useArena((state) => state.status);
  const error = useArena((state) => state.error);
  const project = useArena((state) => state.project);
  const character = useArena((state) => state.character);
  const hud = useSyncExternalStore(engine.subscribe, engine.hud);
  const listed = character?.clips.filter((clip) => clip.listed) ?? [];
  const selected = listed.find((clip) => clip.id === hud.selectedClipId) ?? null;
  const active = character?.clips.find((clip) => clip.id === hud.activeClipId) ?? null;
  const chooserSelection: ProjectChooserSelection = project
    ? project.source === 'sample'
      ? { source: 'sample' }
      : { source: 'saved', projectId: project.id }
    : null;

  useEffect(() => registerAutomation('arena', arenaSnapshot), []);

  useEffect(() => {
    setActiveArenaEngine(engine);
    engine.attachCanvas(canvasRef.current);
    engine.start();
    return () => {
      engine.stop();
      engine.attachCanvas(null);
      setActiveArenaEngine(null);
    };
  }, [engine]);

  useEffect(() => {
    engine.setCharacter(character);
  }, [engine, character]);

  useEffect(() => {
    if (useArena.getState().status === 'idle') void useArena.getState().loadSample();
  }, []);

  useEffect(() => {
    const down = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey || isEditable(event.target)) return;
      if (engine.keyDown(event)) event.preventDefault();
    };
    // Releases are honoured from anywhere so a key can never stay stuck down.
    const up = (event: KeyboardEvent) => {
      if (engine.keyUp(event) && !isEditable(event.target)) event.preventDefault();
    };
    const release = () => engine.releaseAll();
    const visibility = () => {
      if (document.visibilityState !== 'visible') engine.releaseAll();
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', release);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', release);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [engine]);

  function previewClip(clipId: string) {
    engine.previewClip(clipId);
    canvasRef.current?.focus({ preventScroll: true });
  }

  function goToSection(sectionId: string) {
    engine.goToSection(sectionId);
    canvasRef.current?.focus({ preventScroll: true });
  }

  const sections = engine.world.sections;
  const currentSection = sections.find((section) => section.id === hud.section) ?? null;

  const rolesOf = (clipId: string) => ROLE_ORDER.filter((role) => character?.roles[role] === clipId);
  const activeFrames = active?.frames.length ?? 0;

  return (
    <div className="st-arena" data-testid="page-arena">
      <PageHeader
        crumb
        kicker="EXPERIMENT 02 · KEYBOARD PLAYTEST"
        heading="Playtest Arena"
        lead="Drop a sprite project onto a small 2D level and play it with the keyboard: run, jump and land, with each clip mapped to its role."
      />

      <div className="st-arena-workspace">
        <section
          className="st-panel st-arena-stage"
          aria-label="Playtest arena"
          data-testid="arena-status"
          data-status={status}
        >
          <div className="st-arena-labels st-mono">
            <span>
              PROJECT <strong data-testid="arena-project-label">{project?.name ?? '—'}</strong>
            </span>
            <span>
              CLIP <strong data-testid="arena-clip-label">{selected?.name ?? '—'}</strong>
            </span>
            <span>
              SECTION <strong data-testid="arena-section-label">{currentSection?.label ?? '—'}</strong>
            </span>
            <span className={`st-arena-mode ${hud.mode}`} data-testid="arena-mode" data-mode={hud.mode}>
              {hud.mode === 'preview' ? 'PREVIEW · press a move key to play' : `PLAY · ${hud.activeClipName ?? '—'}`}
            </span>
          </div>
          <div className="st-arena-canvas-wrap">
            <canvas
              ref={canvasRef}
              className="st-arena-canvas"
              data-testid="arena-canvas"
              data-state={hud.state}
              data-clip={hud.activeClipName ?? ''}
              data-mode={hud.mode}
              tabIndex={0}
              aria-label="Arena view. Arrow keys or A and D run, Space jumps."
            />
            {status === 'loading' && <div className="st-arena-overlay st-mono">LOADING SAMPLE CHARACTER…</div>}
            {status === 'error' && (
              <div className="st-arena-overlay error" role="alert" data-testid="arena-error">
                <p>{error}</p>
                <button type="button" className="st-btn" data-testid="arena-retry" onClick={() => void useArena.getState().loadSample()}>
                  Load the sample again
                </button>
              </div>
            )}
          </div>
          <div className="st-arena-hud st-mono" data-testid="arena-hud">
            <span>
              STATE <strong data-testid="arena-state">{hud.state}</strong>
            </span>
            <span>
              SHOWING <strong data-testid="arena-active-clip">{hud.activeClipName ?? '—'}</strong>
            </span>
            <span data-testid="arena-frame">
              FRAME {activeFrames > 0 ? `${hud.frameIndex + 1}/${activeFrames}` : '—'}
            </span>
            <span>FACING {hud.facing}</span>
            <span>
              X {hud.x} · FOOT {hud.footY}
            </span>
            <span data-testid="arena-camera">CAM {hud.cameraX}</span>
            <span className="st-arena-grounded" data-on={hud.grounded}>
              {hud.grounded ? 'GROUNDED' : 'AIRBORNE'}
            </span>
          </div>
        </section>

        <aside className="st-arena-side">
          <ProjectChooser
            heading="CHARACTER"
            selected={chooserSelection}
            onSelect={(chosen) => useArena.getState().choose(chosen)}
            testIdPrefix="arena-chooser"
          />

          <section className="st-panel st-pad" aria-label="Animations">
            <div className="st-sec-head">
              <span>ANIMATIONS</span>
              <span className="st-hint">{listed.length} {listed.length === 1 ? 'clip' : 'clips'}</span>
            </div>
            <div className="st-arena-clips" data-testid="arena-clips" data-count={listed.length}>
              {listed.map((clip, index) => {
                const isSelected = clip.id === hud.selectedClipId;
                return (
                  <button
                    key={clip.id}
                    type="button"
                    className={`st-arena-clip${isSelected ? ' selected' : ''}${clip.id === hud.activeClipId ? ' playing' : ''}`}
                    aria-pressed={isSelected}
                    disabled={clip.frames.length === 0}
                    data-testid={`arena-clip-${index}`}
                    data-clip-id={clip.id}
                    data-clip-name={clip.name}
                    data-frame-count={clip.frames.length}
                    data-selected={isSelected ? 'true' : 'false'}
                    onClick={() => previewClip(clip.id)}
                  >
                    <span className="st-arena-clip-name">{clip.name}</span>
                    <span className="st-arena-clip-meta st-mono">
                      {clip.frames.length}f · {clip.fps} fps{clip.loop ? ' · loop' : ''}
                    </span>
                    <span className="st-arena-clip-roles">
                      {rolesOf(clip.id).map((role) => (
                        <span key={role} className="st-chip amber">{role}</span>
                      ))}
                    </span>
                  </button>
                );
              })}
            </div>
            {character && !character.clips.find((clip) => clip.id === character.roles.jump)?.listed && character.roles.jump && (
              <p className="st-fine st-arena-note">No jump clip: the jump pose is the first frame of the run clip.</p>
            )}
            <p className="st-fine st-arena-note">Choosing a clip plays it in place. Any move key returns to play.</p>
          </section>

          <section className="st-panel st-pad" aria-label="Level sections">
            <div className="st-sec-head">
              <span>LEVEL</span>
              <span className="st-hint">{sections.length} test sections</span>
            </div>
            <div className="st-arena-sections" data-testid="arena-sections" data-count={sections.length}>
              {sections.map((section) => {
                const isActive = section.id === hud.section;
                return (
                  <button
                    key={section.id}
                    type="button"
                    className={`st-arena-section${isActive ? ' active' : ''}`}
                    aria-pressed={isActive}
                    data-testid={`arena-section-${section.id}`}
                    data-section-id={section.id}
                    data-active={isActive ? 'true' : 'false'}
                    onClick={() => goToSection(section.id)}
                  >
                    <span>{section.label}</span>
                    <span className="st-mono">x {section.x0}–{section.x1}</span>
                  </button>
                );
              })}
            </div>
            <p className="st-fine st-arena-note">Jump onto the raised platform and walk off its edge; the camera run is long enough to scroll.</p>
          </section>

          <section className="st-panel st-pad" aria-label="Controls" data-testid="arena-controls">
            <div className="st-sec-head">
              <span>CONTROLS</span>
            </div>
            <dl className="st-arena-keys">
              <dt>Run left</dt>
              <dd><kbd>←</kbd> <kbd>A</kbd></dd>
              <dt>Run right</dt>
              <dd><kbd>→</kbd> <kbd>D</kbd></dd>
              <dt>Jump</dt>
              <dd><kbd>Space</kbd> <kbd>↑</kbd> <kbd>W</kbd></dd>
            </dl>
          </section>
        </aside>
      </div>
    </div>
  );
}
