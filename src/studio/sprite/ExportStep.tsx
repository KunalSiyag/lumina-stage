import { useEffect, useState } from 'react';
import type { ExportKind } from '../../shared/export/files';
import { ProjectChooser } from '../components/ProjectChooser';
import { RgbaCanvas } from '../components/RgbaCanvas';
import { useLibrary } from '../library/libraryStore';
import { openSavedProject, useProjectPersistence } from '../library/projectActions';
import { loadFullSample } from './anchorActions';
import { useAnchorFlow } from './anchorFlow';
import { EXPORT_KIND_LABELS, runProjectExport } from './exportActions';
import { scopedExportFlow, useExportFlow } from './exportFlow';
import {
  COLUMN_PRESETS,
  MAX_EXPORT_COLUMNS,
  MIN_EXPORT_COLUMNS,
  buildExportPlan,
  clampExportColumns,
  formatBytes,
  staleSheetCoupledKinds,
} from './exportPlan';
import { useSprite } from './spriteStore';

interface DownloadCardDef {
  kind: ExportKind;
  title: string;
  badge: string;
  description: string;
  buttonLabel: string;
  primary?: boolean;
}

/**
 * Universal Export step: connects the six worker-backed universal writers (PNG sheet, TexturePacker JSON,
 * Aseprite JSON, individual-frame ZIP, selected-clip GIF, selected-clip APNG) to the live saved or in-memory project.
 */
export function ExportStep() {
  const projectId = useSprite((state) => state.projectId);
  const name = useSprite((state) => state.name);
  const saved = useSprite((state) => state.saved);
  const persisted = useSprite((state) => state.persisted);
  const anchor = useSprite((state) => state.anchor);
  const clips = useSprite((state) => state.clips);
  const alignment = useSprite((state) => state.alignment);
  const preview = useSprite((state) => state.preview);
  const setStep = useSprite((state) => state.setStep);
  const reorderClip = useSprite((state) => state.reorderClip);

  const sampleBusy = useAnchorFlow((state) => state.busy === 'sample-project');
  const sampleError = useAnchorFlow((state) => state.importError);
  const persistenceBusy = useProjectPersistence((state) => state.loading || state.saving);
  const libraryItems = useLibrary((state) => state.items);

  // Subscribe to export flow changes and keep project scope aligned.
  useExportFlow();
  const flow = scopedExportFlow(projectId);
  const setCustomBaseName = useExportFlow((state) => state.setCustomBaseName);
  const setColumns = useExportFlow((state) => state.setColumns);
  const selectClip = useExportFlow((state) => state.selectClip);
  const dismissError = useExportFlow((state) => state.dismissError);

  const [columnsDraft, setColumnsDraft] = useState<{ synced: number; text: string } | null>(null);

  useEffect(() => {
    useExportFlow.getState().syncProject(projectId);
  }, [projectId]);

  const plan = buildExportPlan(
    { projectId, name, saved, persisted, clips, alignment, preview },
    {
      customBaseName: flow.customBaseName,
      columns: flow.columns,
      selectedClipId: flow.selectedClipId,
    },
  );

  const busyKind = flow.busyKind;
  const busy = busyKind !== null;

  if (plan.totalFrames === 0) {
    return (
      <div className="st-export-empty-wrap" data-testid="step-export" data-state="empty">
        <section className="st-panel st-source">
          <div className="st-sec-head">
            <span>UNIVERSAL EXPORTS</span>
            <span className="st-chip">No aligned clips yet</span>
          </div>
          <div data-testid="export-empty">
            <p className="st-text">
              {anchor
                ? 'Slice and align at least one clip first, or load the full sample sprite project (idle, walk, and jump) to download all six universal formats right away.'
                : 'Load the full keyless sample sprite project, open a saved project from your library, or build clips in the earlier steps before exporting.'}
            </p>
            {sampleError && (
              <p className="st-banner error" role="alert" data-testid="export-sample-error">
                {sampleError}
              </p>
            )}
            <div className="st-row">
              <button
                type="button"
                className="st-btn-accent lg"
                data-testid="export-load-sample"
                disabled={sampleBusy}
                onClick={() => void loadFullSample()}
              >
                {sampleBusy ? 'Building sample project…' : 'Load sample sprite project'}
              </button>
              <button
                type="button"
                className="st-btn lg"
                data-testid={anchor ? 'export-go-to-slice' : 'export-go-to-anchor'}
                onClick={() => setStep(anchor ? 'slice' : 'anchor')}
              >
                {anchor ? 'Go to Slice and align' : 'Go to Anchor'}
              </button>
            </div>
          </div>
        </section>

        {libraryItems.length > 0 && (
          <ProjectChooser
            heading="OR OPEN A SAVED PROJECT TO EXPORT"
            includeSample={false}
            disabled={sampleBusy || persistenceBusy}
            testIdPrefix="export-empty-chooser"
            onSelect={(chosen) => {
              if (chosen.source === 'saved') {
                void openSavedProject(chosen.id, { makeActive: true, navigate: true, step: 'export' });
              }
            }}
          />
        )}
      </div>
    );
  }

  const staleKinds = staleSheetCoupledKinds(flow.completed, plan);
  const consistentSheetAndJson = staleKinds.length === 0;
  const baseNameInputValue = flow.customBaseName ?? plan.baseName;
  const columnsInputValue = columnsDraft && columnsDraft.synced === plan.requestedColumns ? columnsDraft.text : String(plan.requestedColumns);
  const layout = plan.layout;
  const selectedClip = plan.selectedClip;
  const timing = plan.selectedTiming;

  const sheetCards: DownloadCardDef[] = [
    {
      kind: 'sheet',
      title: 'Uniform-grid PNG sheet',
      badge: 'PNG',
      description: layout
        ? `${layout.width} × ${layout.height} px · ${layout.columns} cols × ${layout.rows} rows · exact straight RGBA (${layout.cellW} × ${layout.cellH} cells).`
        : 'Uniform-grid RGBA sprite sheet.',
      buttonLabel: 'Download PNG sheet',
      primary: true,
    },
    {
      kind: 'texturepacker',
      title: 'TexturePacker JSON',
      badge: 'Phaser · PixiJS',
      description: `Hash frames (${plan.totalFrames}), bottom-centre pivot & anchor {0.5, 1}, meta.image "${plan.metaImage}".`,
      buttonLabel: 'Download TexturePacker JSON',
    },
    {
      kind: 'aseprite',
      title: 'Aseprite JSON',
      badge: 'Phaser numeric',
      description: `Numeric frames "0".."${Math.max(0, plan.totalFrames - 1)}", ${plan.clipSummaries.length} frameTags with ms durations, meta.image "${plan.metaImage}".`,
      buttonLabel: 'Download Aseprite JSON',
    },
    {
      kind: 'zip',
      title: 'Individual-frame ZIP',
      badge: 'ZIP · PNGs',
      description: `${plan.totalFrames} lossless PNG entries (<clip>_<n>.png) in clip order, flat archive with zero extra folders.`,
      buttonLabel: 'Download frame ZIP',
    },
  ];

  const clipCards: DownloadCardDef[] = [
    {
      kind: 'gif',
      title: 'Animated GIF',
      badge: 'GIF89a',
      description:
        selectedClip && timing
          ? `${selectedClip.name}: ${selectedClip.frames.length} ${selectedClip.frames.length === 1 ? 'frame' : 'frames'}, ${timing.gifDelayCs} cs (${timing.gifDelayMs} ms) delay, binary alpha, ${timing.loop ? 'infinite loop' : 'play once'}. Quantized off the UI thread.`
          : 'Animated GIF of the selected clip.',
      buttonLabel: 'Download GIF',
      primary: true,
    },
    {
      kind: 'apng',
      title: 'Lossless APNG',
      badge: 'image/apng',
      description:
        selectedClip && timing
          ? `${selectedClip.name}: ${selectedClip.frames.length} ${selectedClip.frames.length === 1 ? 'frame' : 'frames'}, full RGBA with partial alpha, exact ${timing.apngDelay.num}/${timing.apngDelay.den} s delay, ${timing.loop ? 'infinite loop' : 'play once'}.`
          : 'Lossless APNG of the selected clip.',
      buttonLabel: 'Download APNG',
    },
  ];

  const allFramesFlat = plan.clips.flatMap((clip) => clip.frames);
  const projectSourceText = plan.projectSaved
    ? 'Saved project (IndexedDB)'
    : plan.projectPersisted
      ? 'Saved project (unsaved edits in memory)'
      : 'In-memory project';

  return (
    <div className="st-export-step" data-testid="step-export" data-state="ready" data-busy={busy ? 'true' : 'false'}>
      {busyKind && (
        <div className="st-progress st-export-busy" role="status" aria-live="polite" data-testid="export-busy" data-kind={busyKind}>
          <span className="st-spinner" aria-hidden="true" />
          <span>
            Encoding <strong>{EXPORT_KIND_LABELS[busyKind]}</strong>
            {(busyKind === 'gif' || busyKind === 'apng') && selectedClip ? ` (${selectedClip.name}, ${selectedClip.frames.length} frames)` : ''}{' '}
            off the UI thread in the export worker…
          </span>
        </div>
      )}

      {plan.issue && (
        <div className="st-banner error" role="alert" data-testid="export-plan-issue">
          <p>
            <strong>Export blocked:</strong> {plan.issue} Re-run alignment in Slice and align so every clip shares one cell size.
          </p>
          <div className="st-row">
            <button type="button" className="st-btn" onClick={() => setStep('slice')}>
              Open Slice and align
            </button>
          </div>
        </div>
      )}

      {flow.error && (
        <div className="st-banner error" role="alert" data-testid="export-error" data-kind={flow.error.kind}>
          <p>
            <strong>{EXPORT_KIND_LABELS[flow.error.kind]} failed ({flow.error.name}):</strong> {flow.error.message}
          </p>
          <div className="st-row">
            <button type="button" className="st-btn" data-testid="export-error-dismiss" onClick={dismissError}>
              Dismiss
            </button>
          </div>
        </div>
      )}

      {!consistentSheetAndJson && (
        <div className="st-banner warn" role="status" data-testid="export-consistency-warn">
          <p>
            Sheet settings changed after downloading{' '}
            <span className="st-mono">{staleKinds.map((kind) => flow.completed[kind]?.name ?? kind).join(', ')}</span>. Re-download so the
            PNG sheet and both JSON files share base name <code className="st-mono">{plan.baseName}</code> and{' '}
            <code className="st-mono">{layout?.columns ?? plan.requestedColumns}</code> columns.
          </p>
        </div>
      )}

      {flow.lastExport && !busy && (
        <div
          className="st-banner"
          role="status"
          data-testid="export-last"
          data-kind={flow.lastExport.kind}
          data-filename={flow.lastExport.name}
        >
          <p>
            Downloaded <code className="st-mono">{flow.lastExport.name}</code> ({formatBytes(flow.lastExport.byteLength)},{' '}
            {flow.lastExport.durationMs} ms in worker)
            {flow.lastExport.metaImage ? (
              <>
                {' '}
                · paired with <code className="st-mono">{flow.lastExport.metaImage}</code>
                {flow.lastExport.effectiveColumns ? ` (${flow.lastExport.effectiveColumns} cols)` : ''}
              </>
            ) : null}
            .
          </p>
        </div>
      )}

      <div className="st-export-grid">
        <div className="st-export-main">
          <section className="st-panel st-source" aria-label="Shared export settings" data-testid="export-settings">
            <div className="st-sec-head">
              <span>SHARED BASE NAME &amp; SHEET GRID</span>
              <span
                className={`st-chip ${plan.projectSaved ? 'ok' : 'amber'}`}
                data-testid="export-project-source"
                data-saved={plan.projectSaved ? 'true' : 'false'}
              >
                {projectSourceText}
              </span>
            </div>

            <div className="st-export-settings-row">
              <div className="st-export-field">
                <label className="st-label" htmlFor="st-export-basename">
                  <span>Base file name</span>
                  <span className="st-mono st-hint" data-testid="export-meta-image">
                    meta.image: {plan.metaImage}
                  </span>
                </label>
                <div className="st-export-input-group">
                  <input
                    id="st-export-basename"
                    className="st-input st-mono"
                    type="text"
                    maxLength={80}
                    disabled={busy}
                    data-testid="export-basename"
                    value={baseNameInputValue}
                    onChange={(event) => setCustomBaseName(event.target.value)}
                  />
                  {flow.customBaseName !== null && (
                    <button
                      type="button"
                      className="st-btn"
                      disabled={busy}
                      data-testid="export-basename-reset"
                      onClick={() => setCustomBaseName(null)}
                    >
                      Use project name
                    </button>
                  )}
                </div>
              </div>

              <div className="st-export-field st-export-cols-field">
                <label className="st-label" htmlFor="st-export-columns">
                  <span>Sheet columns</span>
                  {layout && layout.columns !== plan.requestedColumns && (
                    <span className="st-mono st-hint">clamped to {layout.columns}</span>
                  )}
                </label>
                <div className="st-export-cols-controls">
                  <input
                    id="st-export-columns"
                    className="st-input st-mono st-box-num"
                    type="number"
                    min={MIN_EXPORT_COLUMNS}
                    max={MAX_EXPORT_COLUMNS}
                    step={1}
                    disabled={busy}
                    data-testid="export-columns"
                    value={columnsInputValue}
                    onChange={(event) => {
                      const raw = event.target.value;
                      setColumnsDraft({ synced: plan.requestedColumns, text: raw });
                      const parsed = Number(raw);
                      if (raw !== '' && Number.isInteger(parsed) && parsed >= MIN_EXPORT_COLUMNS && parsed <= MAX_EXPORT_COLUMNS) {
                        setColumns(clampExportColumns(parsed));
                      }
                    }}
                    onBlur={() => setColumnsDraft(null)}
                  />
                  <div className="st-export-col-presets" role="group" aria-label="Column presets">
                    {COLUMN_PRESETS.map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        className={`st-btn st-mono${plan.requestedColumns === preset ? ' active' : ''}`}
                        aria-pressed={plan.requestedColumns === preset}
                        disabled={busy}
                        data-testid={`export-columns-preset-${preset}`}
                        onClick={() => {
                          setColumnsDraft(null);
                          setColumns(preset);
                        }}
                      >
                        {preset}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>

            {layout && (
              <div className="st-export-pills" data-testid="export-layout-summary">
                <span className="st-chip">
                  Sheet <strong className="st-mono">{layout.width} × {layout.height} px</strong>
                </span>
                <span className="st-chip">
                  Grid <strong className="st-mono">{layout.columns} × {layout.rows}</strong>
                </span>
                <span className="st-chip">
                  Cell <strong className="st-mono">{layout.cellW} × {layout.cellH} px</strong>
                </span>
                <span className="st-chip">
                  Frames <strong className="st-mono">{plan.totalFrames}</strong>
                  {plan.emptyCells > 0 ? ` (+${plan.emptyCells} empty)` : ''}
                </span>
                <span className="st-chip">
                  Pivot <strong className="st-mono">(0.5, 1)</strong>
                </span>
              </div>
            )}
          </section>

          <section className="st-panel st-source" aria-label="Sheet, metadata, and frame archive exports" data-testid="export-sheet-group">
            <div className="st-sec-head">
              <span>1 · ALL ORDERED CLIPS — SHEET, JSON &amp; ZIP</span>
              <span className="st-mono st-hint">
                {plan.clipSummaries.length} {plan.clipSummaries.length === 1 ? 'clip' : 'clips'} · {plan.totalFrames} frames
              </span>
            </div>
            <p className="st-fine">
              PNG sheet, TexturePacker JSON, and Aseprite JSON always share base name <code className="st-mono">{plan.baseName}</code> and{' '}
              <code className="st-mono">{layout?.columns ?? plan.requestedColumns}</code> columns so <code className="st-mono">meta.image</code>{' '}
              and frame rectangles match.
            </p>
            <div className="st-export-cards">
              {sheetCards.map((card) => {
                const record = flow.completed[card.kind];
                const isBusy = busyKind === card.kind;
                const filename = plan.filenames[card.kind];
                const isStale = staleKinds.includes(card.kind);
                return (
                  <article
                    key={card.kind}
                    className={`st-export-card${record && !isStale ? ' done' : ''}${isBusy ? ' busy' : ''}`}
                    data-testid={`export-card-${card.kind}`}
                    data-done={record ? 'true' : 'false'}
                  >
                    <div className="st-export-card-head">
                      <h3>{card.title}</h3>
                      <span className="st-chip">{card.badge}</span>
                    </div>
                    <p className="st-mono st-export-filename" data-testid={`export-filename-${card.kind}`}>
                      {filename ?? '—'}
                    </p>
                    <p className="st-fine st-export-card-desc">{card.description}</p>
                    <div className="st-export-card-foot">
                      <button
                        type="button"
                        className={card.primary ? 'st-btn-accent' : 'st-btn'}
                        disabled={busy || !plan.ready}
                        data-testid={`export-download-${card.kind}`}
                        data-kind={card.kind}
                        data-busy={isBusy ? 'true' : 'false'}
                        data-done={record ? 'true' : 'false'}
                        onClick={() => void runProjectExport(card.kind)}
                      >
                        {isBusy ? 'Encoding…' : card.buttonLabel}
                      </button>
                      {record && (
                        <span
                          className={`st-mono st-export-receipt${isStale ? ' stale' : ''}`}
                          data-testid={`export-done-${card.kind}`}
                        >
                          {isStale ? 'Settings changed' : `${formatBytes(record.byteLength)}`}
                        </span>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          </section>

          <section className="st-panel st-source" aria-label="Selected-clip GIF and APNG exports" data-testid="export-clip-group">
            <div className="st-sec-head">
              <span>2 · SELECTED CLIP — GIF &amp; APNG</span>
              {selectedClip && (
                <span className="st-mono st-hint" data-testid="export-selected-clip-label">
                  {selectedClip.name} · {selectedClip.frames.length} {selectedClip.frames.length === 1 ? 'frame' : 'frames'} ·{' '}
                  {selectedClip.fps} fps
                </span>
              )}
            </div>

            <div className="st-export-clip-picker" role="group" aria-label="Choose clip for GIF and APNG" data-testid="export-clip-selector">
              {clips
                .filter((clip) => clip.frames.length > 0)
                .map((clip) => {
                  const isSelected = selectedClip?.id === clip.id;
                  return (
                    <button
                      key={clip.id}
                      type="button"
                      className={`st-btn st-export-clip-pill${isSelected ? ' active' : ''}`}
                      aria-pressed={isSelected}
                      disabled={busy}
                      data-testid={`export-clip-${clip.id}`}
                      data-clip-name={clip.name}
                      data-frame-count={clip.frames.length}
                      data-selected={isSelected ? 'true' : 'false'}
                      onClick={() => selectClip(clip.id)}
                    >
                      <span>{clip.name}</span>
                      <span className="st-mono st-fine">
                        {clip.frames.length}f · {clip.fps} fps{clip.loop ? '' : ' · once'}
                      </span>
                    </button>
                  );
                })}
            </div>

            {selectedClip && timing && (
              <p className="st-mono st-fine st-export-timing" data-testid="export-clip-timing">
                Timing: {timing.fps} fps · {timing.loop ? 'loop forever' : 'play once'} · GIF {timing.gifDelayCs} cs ({timing.gifDelayMs} ms) ·
                APNG {timing.apngDelay.num}/{timing.apngDelay.den} s ({((timing.apngDelay.num / timing.apngDelay.den) * 1000).toFixed(1)} ms)
              </p>
            )}

            {selectedClip && !plan.selectedClipMultiFrame && (
              <p className="st-banner warn st-export-single-note" role="status" data-testid="export-single-frame-note">
                <code className="st-mono">{selectedClip.name}</code> has only 1 frame. Pick a multi-frame clip above if you want a moving
                GIF or APNG.
              </p>
            )}

            <div className="st-export-cards">
              {clipCards.map((card) => {
                const record = flow.completed[card.kind];
                const isBusy = busyKind === card.kind;
                const filename = plan.filenames[card.kind];
                const matchesSelected = record && selectedClip && record.clipName === selectedClip.name && record.baseName === plan.baseName;
                return (
                  <article
                    key={card.kind}
                    className={`st-export-card${matchesSelected ? ' done' : ''}${isBusy ? ' busy' : ''}`}
                    data-testid={`export-card-${card.kind}`}
                    data-done={record ? 'true' : 'false'}
                  >
                    <div className="st-export-card-head">
                      <h3>{card.title}</h3>
                      <span className="st-chip">{card.badge}</span>
                    </div>
                    <p className="st-mono st-export-filename" data-testid={`export-filename-${card.kind}`}>
                      {filename ?? '—'}
                    </p>
                    <p className="st-fine st-export-card-desc">{card.description}</p>
                    <div className="st-export-card-foot">
                      <button
                        type="button"
                        className={card.primary ? 'st-btn-accent' : 'st-btn'}
                        disabled={busy || !plan.ready || !selectedClip}
                        data-testid={`export-download-${card.kind}`}
                        data-kind={card.kind}
                        data-busy={isBusy ? 'true' : 'false'}
                        data-done={record ? 'true' : 'false'}
                        onClick={() => void runProjectExport(card.kind)}
                      >
                        {isBusy ? 'Encoding…' : card.buttonLabel}
                      </button>
                      {record && (
                        <span className="st-mono st-export-receipt" data-testid={`export-done-${card.kind}`}>
                          {formatBytes(record.byteLength)}
                        </span>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          </section>

          <section className="st-panel st-source" aria-label="Godot 4 sprite bundle" data-testid="export-godot-group">
            <div className="st-sec-head">
              <span>3 · GODOT 4 — COMPLETE IMPORT-FIRST PACKAGE</span>
              <span className="st-chip">6 files</span>
            </div>
            <p className="st-fine">
              One flat ZIP with the ordered color sheet, a matching OpenGL Y+ normal sheet generated locally by silhouette inflation,
              unlit SpriteFrames, CanvasTexture, lit SpriteFrames, and import-first instructions.
            </p>
            <div className="st-export-cards">
              <article
                className={`st-export-card${flow.completed.godot ? ' done' : ''}${busyKind === 'godot' ? ' busy' : ''}`}
                data-testid="export-card-godot"
                data-done={flow.completed.godot ? 'true' : 'false'}
              >
                <div className="st-export-card-head">
                  <h3>Godot 4 sprite bundle</h3>
                  <span className="st-chip">ZIP · SpriteFrames</span>
                </div>
                <p className="st-mono st-export-filename" data-testid="export-filename-godot">
                  {plan.filenames.godot ?? '—'}
                </p>
                <p className="st-fine st-export-card-desc" data-testid="export-godot-contents">
                  {plan.baseName}.png · {plan.baseName}_n.png · {plan.baseName}.tres · {plan.baseName}_canvas.tres ·{' '}
                  {plan.baseName}_lit.tres · README.txt
                </p>
                <p className="st-banner st-export-godot-import">
                  Copy all six files into one Godot project folder, then open or focus the editor and wait for both PNGs to import
                  before loading the resources or running a script.
                </p>
                <div className="st-export-card-foot">
                  <button
                    type="button"
                    className="st-btn-accent"
                    disabled={busy || !plan.ready}
                    data-testid="export-download-godot"
                    data-kind="godot"
                    data-busy={busyKind === 'godot' ? 'true' : 'false'}
                    data-done={flow.completed.godot ? 'true' : 'false'}
                    onClick={() => void runProjectExport('godot')}
                  >
                    {busyKind === 'godot' ? 'Building bundle…' : 'Download Godot ZIP'}
                  </button>
                  {flow.completed.godot && (
                    <span className="st-mono st-export-receipt" data-testid="export-done-godot">
                      {formatBytes(flow.completed.godot.byteLength)}
                    </span>
                  )}
                </div>
              </article>
            </div>
          </section>
        </div>

        <aside className="st-export-sidebar" aria-label="Sheet layout preview and clip order">
          {layout && (
            <section className="st-panel st-source" aria-label="Uniform-grid sheet preview" data-testid="export-grid-preview">
              <div className="st-sec-head">
                <span>SHEET PACKING PREVIEW</span>
                <span className="st-mono st-hint">
                  {layout.columns}×{layout.rows} · {layout.width}×{layout.height}
                </span>
              </div>
              <div
                className="st-export-sheet-grid"
                style={{ gridTemplateColumns: `repeat(${layout.columns}, minmax(0, 1fr))` }}
                data-columns={layout.columns}
                data-rows={layout.rows}
              >
                {layout.frames.map((cell) => {
                  const frame = allFramesFlat[cell.index]!;
                  const isClipSelected = selectedClip?.name === cell.clip;
                  return (
                    <figure
                      key={cell.name}
                      className={`st-export-cell${isClipSelected ? ' highlight' : ''}`}
                      data-testid={`export-cell-${cell.index}`}
                    >
                      <div className="st-checker st-export-cell-art">
                        <RgbaCanvas
                          image={frame}
                          label={`${cell.name}, global frame ${cell.index}`}
                          className="st-export-cell-canvas"
                        />
                      </div>
                      <figcaption className="st-mono st-export-cell-cap" title={`${cell.name} (${cell.x}, ${cell.y})`}>
                        <span>#{cell.index}</span>
                        <span>{cell.name}</span>
                      </figcaption>
                    </figure>
                  );
                })}
                {Array.from({ length: plan.emptyCells }, (_, idx) => (
                  <div key={`empty-${idx}`} className="st-export-cell empty" aria-label="Empty trailing cell">
                    <div className="st-export-cell-art st-mono st-fine">empty</div>
                    <div className="st-mono st-export-cell-cap">#{layout.frames.length + idx}</div>
                  </div>
                ))}
              </div>
            </section>
          )}

          <section className="st-panel st-source" aria-label="Ordered clips in export" data-testid="export-clip-order">
            <div className="st-sec-head">
              <span>CLIP ORDER ({plan.clipSummaries.length})</span>
              <span className="st-hint">Sheet · JSON · ZIP</span>
            </div>
            <p className="st-fine">
              Sheets, Aseprite <code className="st-mono">frameTags</code>, TexturePacker animations, and ZIP entries follow this exact order.
            </p>
            <ol className="st-export-order-list">
              {plan.clipSummaries.map((clip, index) => {
                const isSelected = selectedClip?.id === clip.id;
                return (
                  <li
                    key={clip.id}
                    className={`st-export-order-item${isSelected ? ' selected' : ''}`}
                    data-testid={`export-order-item-${clip.id}`}
                    data-clip-name={clip.name}
                  >
                    <div className="st-export-order-info">
                      <span className="st-export-order-name">{clip.name}</span>
                      <span className="st-mono st-fine">
                        frames {clip.from}–{clip.to} ({clip.frameCount}) · {clip.fps} fps{clip.loop ? ' · loop' : ' · once'}
                      </span>
                    </div>
                    <div className="st-export-order-btns">
                      <button
                        type="button"
                        className="st-btn"
                        aria-label={`Move ${clip.name} up`}
                        disabled={busy || index === 0}
                        data-testid={`export-clip-up-${clip.id}`}
                        onClick={() => reorderClip(index, index - 1)}
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        className="st-btn"
                        aria-label={`Move ${clip.name} down`}
                        disabled={busy || index === plan.clipSummaries.length - 1}
                        data-testid={`export-clip-down-${clip.id}`}
                        onClick={() => reorderClip(index, index + 1)}
                      >
                        ↓
                      </button>
                    </div>
                  </li>
                );
              })}
            </ol>
            <div className="st-row">
              <button type="button" className="st-btn" data-testid="export-back-preview" onClick={() => setStep('preview')}>
                Back to Preview
              </button>
              <button type="button" className="st-btn" data-testid="export-back-repair" onClick={() => setStep('repair')}>
                Back to Repair
              </button>
            </div>
          </section>

          {libraryItems.length > 0 && (
            <ProjectChooser
              heading="SWITCH SAVED PROJECT"
              includeSample={false}
              disabled={busy || persistenceBusy}
              selected={persisted ? { source: 'saved', projectId } : null}
              testIdPrefix="export-saved-chooser"
              onSelect={(chosen) => {
                if (chosen.source === 'saved' && chosen.id !== projectId) {
                  void openSavedProject(chosen.id, { makeActive: true, navigate: true, step: 'export' });
                }
              }}
            />
          )}
        </aside>
      </div>
    </div>
  );
}
