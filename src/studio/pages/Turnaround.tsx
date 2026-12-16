import { useEffect, useRef } from 'react';
import { registerAutomation } from '../automation';
import { PageHeader } from '../components/PageHeader';
import { RgbaCanvas } from '../components/RgbaCanvas';
import { DIRECTION_NAMES, SHEET_LAYOUTS, TURNAROUND_DIRECTIONS, wheelStep, type SheetLayoutId } from '../turnaround/directions';
import { SavedTurnaroundsPanel } from '../turnaround/SavedTurnaroundsPanel';
import { TurnaroundGeneratePanel } from '../turnaround/TurnaroundGeneratePanel';
import { turnaroundAutomationSnapshot } from '../turnaround/turnaroundAutomation';
import { turnaroundBaseName, useTurnaround } from '../turnaround/turnaroundStore';
import '../turnaround/turnaround.css';

const LAYOUT_IDS: readonly SheetLayoutId[] = ['8x1', '4x2'];

/** Compass rose cells, row by row; null is the centre. */
const COMPASS = ['NW', 'N', 'NE', 'W', null, 'E', 'SW', 'S', 'SE'] as const;

function ignoresKeys(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable || target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT') return true;
  return target.closest('[role="dialog"]') !== null;
}

export function TurnaroundPage() {
  const stageRef = useRef<HTMLDivElement>(null);
  const status = useTurnaround((state) => state.status);
  const error = useTurnaround((state) => state.error);
  const turnaround = useTurnaround((state) => state.turnaround);
  const index = useTurnaround((state) => state.index);
  const layout = useTurnaround((state) => state.layout);
  const exportBusy = useTurnaround((state) => state.exportBusy);
  const exportError = useTurnaround((state) => state.exportError);
  const lastExport = useTurnaround((state) => state.lastExport);

  const view = turnaround?.views[index] ?? null;
  const direction = TURNAROUND_DIRECTIONS[index]!;
  const ready = status === 'ready' && turnaround !== null;
  const spec = SHEET_LAYOUTS[layout];

  useEffect(() => registerAutomation('turnaround', turnaroundAutomationSnapshot), []);

  useEffect(() => {
    if (useTurnaround.getState().status === 'idle') void useTurnaround.getState().loadSample();
  }, []);

  useEffect(() => {
    const down = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey || ignoresKeys(event.target)) return;
      if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
      if (!useTurnaround.getState().turnaround) return;
      event.preventDefault();
      useTurnaround.getState().step(event.key === 'ArrowRight' ? 1 : -1, 'key', event.key);
    };
    window.addEventListener('keydown', down);
    return () => window.removeEventListener('keydown', down);
  }, []);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    // A native listener, because React's wheel listener is passive and could not keep the page from scrolling.
    const wheel = (event: WheelEvent) => {
      const step = wheelStep(event.deltaY, event.deltaX);
      if (step === 0 || !useTurnaround.getState().turnaround) return;
      event.preventDefault();
      useTurnaround.getState().step(step, 'wheel', step > 0 ? 'forward' : 'back');
    };
    stage.addEventListener('wheel', wheel, { passive: false });
    return () => stage.removeEventListener('wheel', wheel);
  }, []);

  const step = (delta: -1 | 1) => useTurnaround.getState().step(delta, 'button', delta > 0 ? 'next' : 'previous');

  return (
    <div className="st-turn" data-testid="page-turnaround">
      <PageHeader
        crumb
        kicker="EXPERIMENT 05 · EIGHT DIRECTIONS"
        heading="Turnaround"
        lead="Walk around a character one compass step at a time, generate eight views of your own reference, and export them as one game-ready sheet in the same order."
      />

      <div className="st-turn-workspace">
        <section className="st-panel st-turn-viewer" aria-label="Turnaround viewer" data-testid="turnaround-status" data-status={status}>
          <div className="st-turn-labels st-mono">
            <span>
              SOURCE <strong data-testid="turnaround-source">{turnaround?.source.name ?? '—'}</strong>
            </span>
            <span>
              CELL <strong>{turnaround ? `${turnaround.cell.w}×${turnaround.cell.h}` : '—'}</strong>
            </span>
            <span className={`st-turn-sample-chip${turnaround?.source.kind === 'generated' ? ' generated' : ''}`} data-testid="turnaround-source-kind">
              {turnaround ? (turnaround.source.kind === 'sample' ? 'BUNDLED SAMPLE · NO KEY' : 'GENERATED · SAVED PROJECT') : ''}
            </span>
          </div>

          <div
            ref={stageRef}
            className="st-turn-stage st-checker"
            data-testid="turnaround-stage"
            data-direction={ready ? direction : ''}
            tabIndex={0}
            aria-label="Turnaround view. Arrow keys, the mouse wheel or the side buttons rotate the character."
          >
            {view && (
              <RgbaCanvas
                image={view.image}
                label={`${view.direction}: ${DIRECTION_NAMES[view.direction]}`}
                testId="turnaround-view"
                className="st-turn-canvas"
              />
            )}
            <button
              type="button"
              className="st-turn-arrow prev"
              data-testid="turnaround-prev"
              aria-label="Previous direction"
              disabled={!ready}
              onClick={() => step(-1)}
            >
              ‹
            </button>
            <button
              type="button"
              className="st-turn-arrow next"
              data-testid="turnaround-next"
              aria-label="Next direction"
              disabled={!ready}
              onClick={() => step(1)}
            >
              ›
            </button>
            {status === 'loading' && <div className="st-turn-overlay st-mono">SLICING THE TURNAROUND…</div>}
            {status === 'error' && (
              <div className="st-turn-overlay error" role="alert" data-testid="turnaround-error">
                <p>{error}</p>
                <button type="button" className="st-btn" data-testid="turnaround-retry" onClick={() => void useTurnaround.getState().loadSample()}>
                  Load the sample again
                </button>
              </div>
            )}
          </div>

          <div className="st-turn-readout">
            <span className="st-turn-direction st-mono" data-testid="turnaround-direction" data-direction={ready ? direction : ''}>
              {ready ? direction : '—'}
            </span>
            <span className="st-turn-direction-name" data-testid="turnaround-direction-name">
              {ready ? DIRECTION_NAMES[direction] : 'Loading the views'}
            </span>
            <span className="st-turn-position st-mono" data-testid="turnaround-position">
              {ready ? `${index + 1} / ${TURNAROUND_DIRECTIONS.length}` : ''}
            </span>
          </div>

          <div className="st-turn-strip" role="group" aria-label="Directions" data-testid="turnaround-directions" data-count={turnaround?.views.length ?? 0}>
            {turnaround?.views.map((entry, position) => {
              const selected = position === index;
              return (
                <button
                  key={entry.direction}
                  type="button"
                  className={`st-turn-chip${selected ? ' selected' : ''}`}
                  aria-pressed={selected}
                  data-testid={`turnaround-dir-${entry.direction}`}
                  data-direction={entry.direction}
                  data-index={position}
                  data-selected={selected ? 'true' : 'false'}
                  onClick={() => useTurnaround.getState().select(position, 'select', entry.direction)}
                >
                  <span className="st-turn-chip-thumb st-checker">
                    <RgbaCanvas image={entry.image} label={`${entry.direction} thumbnail`} className="st-turn-chip-canvas" />
                  </span>
                  <span className="st-turn-chip-label st-mono">{entry.direction}</span>
                </button>
              );
            })}
          </div>
        </section>

        <aside className="st-turn-side">
          <SavedTurnaroundsPanel />

          <section className="st-panel st-pad" aria-label="Compass">
            <div className="st-sec-head">
              <span>FACING</span>
              <span className="st-hint">seen from above</span>
            </div>
            <div className="st-turn-compass" data-testid="turnaround-compass" aria-hidden="true">
              {COMPASS.map((label, cell) =>
                label === null ? (
                  <span key={cell} className="st-turn-compass-hub" />
                ) : (
                  <span key={label} className={`st-turn-compass-point st-mono${ready && label === direction ? ' active' : ''}`}>
                    {label}
                  </span>
                ),
              )}
            </div>
            <p className="st-fine st-turn-note">S faces the camera, N faces away, E faces screen-right, W faces screen-left.</p>
          </section>

          <section className="st-panel st-pad" aria-label="Export sheet" data-testid="turnaround-export-panel">
            <div className="st-sec-head">
              <span>EXPORT SHEET</span>
              <span className="st-hint">PNG · 8 cells</span>
            </div>
            <div className="st-seg st-turn-seg" role="group" aria-label="Sheet layout">
              {LAYOUT_IDS.map((id) => (
                <button
                  key={id}
                  type="button"
                  className={id === layout ? 'active' : ''}
                  aria-pressed={id === layout}
                  data-testid={`turnaround-layout-${id}`}
                  onClick={() => useTurnaround.getState().setLayout(id)}
                >
                  {SHEET_LAYOUTS[id].label}
                </button>
              ))}
            </div>
            <div
              className="st-turn-sheet-map"
              data-testid="turnaround-sheet-map"
              data-layout={layout}
              style={{ gridTemplateColumns: `repeat(${spec.columns}, minmax(0, 1fr))` }}
            >
              {TURNAROUND_DIRECTIONS.map((label) => (
                <span key={label} className={`st-turn-sheet-cell st-mono${ready && label === direction ? ' active' : ''}`}>
                  {label}
                </span>
              ))}
            </div>
            <p className="st-fine st-turn-note">
              Cells read left to right, then top to bottom, in viewer order. Each cell is{' '}
              {turnaround ? `${turnaround.cell.w}×${turnaround.cell.h}` : 'one shared size'} with the feet on one baseline
              {turnaround ? `, so the sheet is ${spec.columns * turnaround.cell.w}×${spec.rows * turnaround.cell.h} px.` : '.'}
            </p>
            <button
              type="button"
              className="st-btn-accent st-turn-export"
              data-testid="turnaround-export"
              disabled={!ready || exportBusy}
              onClick={() => void useTurnaround.getState().exportSheet()}
            >
              {exportBusy ? 'Exporting…' : `Download ${turnaround ? turnaroundBaseName(turnaround, layout) : 'sheet'}.png`}
            </button>
            {exportError && (
              <p className="st-notice st-turn-export-error" role="alert" data-testid="turnaround-export-error">
                {exportError}
              </p>
            )}
            {lastExport && !exportError && (
              <p className="st-fine st-turn-export-result" data-testid="turnaround-export-result" data-match={lastExport.cellsMatchViews ? 'true' : 'false'}>
                Saved <strong className="st-mono">{lastExport.name}</strong> ({lastExport.width}×{lastExport.height}, {Math.round(lastExport.byteLength / 1024)} KB).{' '}
                {lastExport.cellsMatchViews
                  ? 'Read back: all eight cells match the viewer.'
                  : 'Read back: some cells differ from the viewer.'}
              </p>
            )}
          </section>

          <section className="st-panel st-pad" aria-label="Sheet order" data-testid="turnaround-order">
            <div className="st-sec-head">
              <span>ORDER</span>
              <span className="st-hint">reordered by label</span>
            </div>
            <dl className="st-turn-order">
              <dt>Source sheet</dt>
              <dd className="st-mono" data-testid="turnaround-sheet-order">{turnaround?.source.sheetDirections.join(' · ') ?? '—'}</dd>
              <dt>Viewer and export</dt>
              <dd className="st-mono" data-testid="turnaround-viewer-order">{TURNAROUND_DIRECTIONS.join(' · ')}</dd>
            </dl>
          </section>

          <section className="st-panel st-pad" aria-label="Controls" data-testid="turnaround-controls">
            <div className="st-sec-head">
              <span>CONTROLS</span>
            </div>
            <dl className="st-turn-keys">
              <dt>Next direction</dt>
              <dd><kbd>→</kbd> <kbd>wheel ↓</kbd> <kbd>›</kbd></dd>
              <dt>Previous direction</dt>
              <dd><kbd>←</kbd> <kbd>wheel ↑</kbd> <kbd>‹</kbd></dd>
            </dl>
            <p className="st-fine st-turn-note">Each key press, wheel notch or click moves exactly one step and wraps from NW back to N.</p>
          </section>
        </aside>
      </div>

      <TurnaroundGeneratePanel />
    </div>
  );
}
