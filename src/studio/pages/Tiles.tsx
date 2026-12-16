import { useEffect, type CSSProperties } from 'react';
import { registerAutomation } from '../automation';
import { PageHeader } from '../components/PageHeader';
import { RgbaCanvas } from '../components/RgbaCanvas';
import { MaterialGeneratePanel } from '../tiles/MaterialGeneratePanel';
import { TilePainter } from '../tiles/TilePainter';
import { SEAM_RATIO_LIMIT } from '../../shared/pipeline/seam';
import { tilesSnapshot } from '../tiles/tilesAutomation';
import { LAYOUT_LABELS, TILE_SIZES, useTiles, type TileSizeId } from '../tiles/tilesStore';
import type { TilesetLayout } from '../../shared/export/tileset-manifest';
import '../tiles/tiles.css';

const LAYOUTS: readonly TilesetLayout[] = ['corner', 'blob'];

const LAYOUT_NOTES: Record<TilesetLayout, string> = {
  corner: 'Match Corners in Godot, a corner Wang set in Tiled.',
  blob: 'Match Corners and Sides in Godot, a mixed Wang set in Tiled.',
};

function seamMeter(ratio: number): CSSProperties {
  return { '--fill': `${Math.min(100, (ratio / SEAM_RATIO_LIMIT) * 100)}%` } as CSSProperties;
}

function ratioText(value: number): string {
  return Number.isFinite(value) ? value.toFixed(3) : '∞';
}

/** The Tileset Forge: one seamless material becomes both autotile layouts, a terrain painter and engine downloads. */
export function TilesPage() {
  const status = useTiles((state) => state.status);
  const error = useTiles((state) => state.error);
  const material = useTiles((state) => state.material);
  const seam = useTiles((state) => state.seam);
  const layout = useTiles((state) => state.layout);
  const tileSize = useTiles((state) => state.tileSize);
  const composeStatus = useTiles((state) => state.composeStatus);
  const composeError = useTiles((state) => state.composeError);
  const composition = useTiles((state) => state.composition);
  const painter = useTiles((state) => state.painter);
  const exportBusy = useTiles((state) => state.exportBusy);
  const exportError = useTiles((state) => state.exportError);
  const lastExport = useTiles((state) => state.lastExport);

  useEffect(() => registerAutomation('tiles', tilesSnapshot), []);

  useEffect(() => {
    if (useTiles.getState().status === 'idle') void useTiles.getState().loadSample();
  }, []);

  const ready = status === 'ready' && material !== null;

  return (
    <div className="st-tiles" data-testid="page-tiles">
      <PageHeader
        crumb
        kicker="EXPERIMENT 03 · SEAMLESS MATERIALS"
        heading="Tileset Forge"
        lead="Turn one seamless material into a corner or blob autotile set, paint a terrain with its stamps, and export the sheet with its Godot TileSet and Tiled tileset."
      />

      <div className="st-tiles-workspace">
        <div className="st-tiles-main">
          <section
            className="st-panel"
            aria-label="Material and seam check"
            data-testid="tiles-status"
            data-status={status}
            data-material-source={material?.source ?? ''}
          >
            <div className="st-tiles-labels st-mono">
              <span>
                MATERIAL <strong data-testid="tiles-material-name">{material?.name ?? '—'}</strong>
              </span>
              <span>
                SIZE <strong>{material ? `${material.image.width}×${material.image.height}` : '—'}</strong>
              </span>
              <span className={`st-tiles-chip${material?.source === 'generated' ? ' generated' : ''}`} data-testid="tiles-material-kind">
                {material ? (material.source === 'sample' ? 'BUNDLED SAMPLE · NO KEY' : 'GENERATED · NB3') : ''}
              </span>
            </div>

            <div className="st-tiles-split">
              <div className="st-tiles-material-view st-checker" data-testid="tiles-material" data-hash={material?.hash ?? ''}>
                {material && <RgbaCanvas image={material.image} label={`${material.name} material`} testId="tiles-material-view" />}
              </div>
              <div className="st-tiles-seam" data-testid="tiles-seam" data-pass={seam ? String(seam.seamless) : ''} data-h-ratio={seam ? String(seam.horizontal.ratio) : ''} data-v-ratio={seam ? String(seam.vertical.ratio) : ''}>
                <div className="st-sec-head">
                  <span>WRAP CHECK</span>
                  <span className="st-hint">ratio ≤ {SEAM_RATIO_LIMIT} passes</span>
                </div>
                {seam ? (
                  <>
                    <div className="st-tiles-seam-row" data-testid="tiles-seam-h" data-pass={String(seam.horizontal.pass)} data-ratio={String(seam.horizontal.ratio)}>
                      <span>HORIZONTAL</span>
                      <span className={`st-tiles-meter${seam.horizontal.pass ? ' pass' : ''}`} style={seamMeter(seam.horizontal.ratio)}>
                        <span />
                      </span>
                      <span className="st-mono">
                        {ratioText(seam.horizontal.ratio)} {seam.horizontal.pass ? 'PASS' : 'FAIL'}
                      </span>
                    </div>
                    <div className="st-tiles-seam-row" data-testid="tiles-seam-v" data-pass={String(seam.vertical.pass)} data-ratio={String(seam.vertical.ratio)}>
                      <span>VERTICAL</span>
                      <span className={`st-tiles-meter${seam.vertical.pass ? ' pass' : ''}`} style={seamMeter(seam.vertical.ratio)}>
                        <span />
                      </span>
                      <span className="st-mono">
                        {ratioText(seam.vertical.ratio)} {seam.vertical.pass ? 'PASS' : 'FAIL'}
                      </span>
                    </div>
                    <p className="st-fine st-tiles-note">
                      {seam.seamless
                        ? 'The material wraps cleanly on both axes: opposite edges continue the pattern.'
                        : 'At least one axis breaks at the wrap. You can still compose, but tiled terrain will show a seam.'}{' '}
                      Verdict:{' '}
                      <span className={`st-tiles-verdict${seam.seamless ? ' pass' : ' fail'}`} data-testid="tiles-seam-verdict">
                        {seam.seamless ? 'SEAMLESS' : 'SEAMS DETECTED'}
                      </span>
                    </p>
                  </>
                ) : (
                  <p className="st-fine st-tiles-note" data-testid="tiles-seam-pending">
                    {status === 'loading' ? 'Measuring the material’s wrap…' : 'No material loaded yet.'}
                  </p>
                )}
              </div>
            </div>

            {status === 'error' && (
              <div className="st-banner error" role="alert" data-testid="tiles-error">
                <p>{error}</p>
                <button type="button" className="st-btn" data-testid="tiles-retry" onClick={() => void useTiles.getState().loadSample()}>
                  Load the sample again
                </button>
              </div>
            )}
          </section>

          <section className="st-panel" aria-label="Autotile set" data-testid="tiles-compose-panel">
            <div className="st-tiles-labels st-mono">
              <span>
                AUTOTILE <strong>{composition ? LAYOUT_LABELS[composition.layout].toUpperCase() : 'SET'}</strong>
              </span>
              <span>
                TILES <strong data-testid="tiles-tile-count">{composition ? String(composition.tileCount) : '—'}</strong>
              </span>
              <span className="st-tiles-chip" data-testid="tiles-compose-status" data-status={composeStatus}>
                {composeStatus === 'composing' ? 'COMPOSING…' : composeStatus === 'ready' ? 'COMPOSED LOCALLY' : ''}
              </span>
            </div>

            <div className="st-tiles-controls">
              <span className="st-tiles-controls-label">LAYOUT</span>
              <div className="st-seg" role="group" aria-label="Autotile layout" data-testid="tiles-layout">
                {LAYOUTS.map((id) => (
                  <button
                    key={id}
                    type="button"
                    className={id === layout ? 'active' : ''}
                    aria-pressed={id === layout}
                    data-testid={`tiles-layout-${id}`}
                    onClick={() => useTiles.getState().setLayout(id)}
                  >
                    {LAYOUT_LABELS[id]}
                  </button>
                ))}
              </div>
              <span className="st-tiles-controls-label">TILE</span>
              <div className="st-seg" role="group" aria-label="Tile size" data-testid="tiles-tilesize">
                {TILE_SIZES.map((size: TileSizeId) => (
                  <button
                    key={size}
                    type="button"
                    className={size === tileSize ? 'active' : ''}
                    aria-pressed={size === tileSize}
                    data-testid={`tiles-tilesize-${size}`}
                    onClick={() => useTiles.getState().setTileSize(size)}
                  >
                    {size}px
                  </button>
                ))}
              </div>
            </div>

            <div
              className="st-tiles-sheet-view"
              data-testid="tiles-composed"
              data-status={composeStatus}
              data-layout={composition?.layout ?? layout}
              data-tile-count={composition ? String(composition.tileCount) : ''}
              data-tile-size={composition ? String(composition.tileSize) : ''}
              data-sheet-width={composition ? String(composition.sheet.width) : ''}
              data-sheet-height={composition ? String(composition.sheet.height) : ''}
            >
              {composition ? (
                <RgbaCanvas image={composition.sheet} label={`Composed ${LAYOUT_LABELS[composition.layout]} sheet`} testId="tiles-sheet" />
              ) : (
                <p className="st-fine st-tiles-note" data-testid="tiles-compose-pending">
                  {composeStatus === 'composing' ? 'Composing the autotile sheet…' : composeError ?? 'Waiting for a material.'}
                </p>
              )}
            </div>

            {composition && (
              <p className="st-tiles-compose-meta st-mono" data-testid="tiles-compose-meta">
                <span>
                  <strong>{composition.tileCount}</strong> {composition.layout} tiles
                </span>
                <span>
                  sheet <strong>
                    {composition.manifest.columns}×{composition.manifest.rows}
                  </strong>
                </span>
                <span>
                  png <strong>
                    {composition.sheet.width}×{composition.sheet.height}
                  </strong>
                </span>
                <span>
                  file <strong>{composition.manifest.image}</strong>
                </span>
                <span>{LAYOUT_NOTES[composition.layout]}</span>
              </p>
            )}
            {composeError && (
              <p className="st-notice" role="alert" data-testid="tiles-compose-error">
                {composeError}
              </p>
            )}
          </section>

          <section className="st-panel" aria-label="Terrain painter" data-testid="tiles-painter-panel">
            <div className="st-tiles-labels st-mono">
              <span>
                PAINTER <strong>
                  {painter.cols}×{painter.rows}
                </strong>
              </span>
              <span>
                STAMP <strong data-testid="tiles-selected-tile">{painter.selectedTile === null ? '—' : `#${painter.selectedTile}`}</strong>
              </span>
              <span className="st-tiles-chip">
                <span data-testid="tiles-painter-painted" data-painted={String(painter.cells.length)}>
                  {painter.cells.length} painted
                </span>
              </span>
            </div>

            <div className="st-tiles-palette" role="group" aria-label="Stamp palette" data-testid="tiles-palette" data-count={composition ? String(composition.tileCount) : '0'}>
              {composition?.tileImages.map((image, index) => {
                const selected = painter.selectedTile === index;
                return (
                  <button
                    key={index}
                    type="button"
                    className={`st-tiles-stamp${selected ? ' selected' : ''}`}
                    aria-pressed={selected}
                    data-testid={`tiles-tile-${index}`}
                    data-index={String(index)}
                    data-mask={String(composition.manifest.tiles[index]?.mask ?? '')}
                    data-selected={selected ? 'true' : 'false'}
                    onClick={() => useTiles.getState().selectTile(selected ? null : index)}
                  >
                    <RgbaCanvas image={image} label={`Stamp ${index}`} />
                    <span className="st-tiles-stamp-label st-mono">
                      <span>#{index}</span>
                      <span>{composition.manifest.tiles[index]?.mask}</span>
                    </span>
                  </button>
                );
              })}
            </div>

            {composition ? (
              <TilePainter sheet={composition.sheet} manifest={composition.manifest} testId="tiles-painter" />
            ) : (
              <div className="st-tiles-painter-view">
                <p className="st-fine st-tiles-note">The painter opens once a set is composed.</p>
              </div>
            )}

            <div className="st-tiles-painter-bar">
              <span className="st-fine">Drag paints the cells you cross; a click paints one cell; release stops.</span>
              <button type="button" className="st-btn" data-testid="tiles-painter-clear" disabled={painter.cells.length === 0} onClick={() => useTiles.getState().clearPainter()}>
                Clear grid
              </button>
            </div>
          </section>
        </div>

        <aside className="st-tiles-side">
          <section className="st-panel st-pad" aria-label="Download the tileset" data-testid="tiles-export-panel">
            <div className="st-sec-head">
              <span>DOWNLOAD</span>
              <span className="st-hint">read back after save</span>
            </div>

            {(['corner', 'blob'] as const).map((group) => (
              <div className="st-tiles-export-group" key={group} data-testid={`tiles-export-${group}`}>
                <div className="st-tiles-export-group-title st-mono">
                  <span>{LAYOUT_LABELS[group].toUpperCase()}</span>
                  <span>{LAYOUT_NOTES[group]}</span>
                </div>
                <div className="st-tiles-export-row">
                  {(['png', 'tres', 'tsj'] as const).map((kind) => {
                    const busy = exportBusy === `${group}-${kind}`;
                    const disabled = !ready || (exportBusy !== null && !busy);
                    return (
                      <button
                        key={kind}
                        type="button"
                        className="st-btn"
                        data-testid={`tiles-download-${group}-${kind}`}
                        data-busy={busy ? 'true' : 'false'}
                        disabled={disabled}
                        onClick={() => void useTiles.getState().download(group, kind)}
                      >
                        {busy ? 'Saving…' : kind === 'png' ? 'PNG sheet' : kind === 'tres' ? 'Godot .tres' : 'Tiled .tsj'}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}

            <p className="st-fine st-tiles-note">
              Engine files are named <span className="st-mono">tiles.png</span>, <span className="st-mono">tiles.tres</span> and{' '}
              <span className="st-mono">tiles.tsj</span>, because Godot and Tiled resolve the sheet as a sibling file with that
              exact name. Keep each layout's three files together in their own folder.
            </p>

            {exportError && (
              <p className="st-notice st-tiles-export-error" role="alert" data-testid="tiles-export-error">
                {exportError}
              </p>
            )}
            {lastExport && !exportError && (
              <p className="st-fine st-tiles-export-result" data-testid="tiles-export-result" data-kind={lastExport.kind} data-layout={lastExport.layout} data-name={lastExport.name} data-bytes={String(lastExport.byteLength)} data-verified={String(lastExport.verified)}>
                Saved <strong className="st-mono">{lastExport.name}</strong> ({lastExport.sheetWidth}×{lastExport.sheetHeight}, {Math.round(lastExport.byteLength / 1024)} KB,{' '}
                {LAYOUT_LABELS[lastExport.layout]}). {lastExport.verified ? 'Read back: it matches the composed sheet.' : 'Read back: the file did not match the composed sheet.'}
              </p>
            )}
          </section>

          <section className="st-panel st-pad" aria-label="Painter guide" data-testid="tiles-guide">
            <div className="st-sec-head">
              <span>PAINTER GUIDE</span>
            </div>
            <dl className="st-tiles-keys">
              <dt>Paint</dt>
              <dd>press and drag across cells</dd>
              <dt>One cell</dt>
              <dd>click it</dd>
              <dt>Stop</dt>
              <dd>release the pointer</dd>
              <dt>Empty cell</dt>
              <dd>dark checker, no stamp</dd>
            </dl>
            <p className="st-fine st-tiles-note">
              The grid state and the rendered canvas always agree: every painted cell holds exactly the stamp you selected,
              pixel for pixel, and no other cell changes.
            </p>
          </section>
        </aside>
      </div>

      <MaterialGeneratePanel />
    </div>
  );
}
