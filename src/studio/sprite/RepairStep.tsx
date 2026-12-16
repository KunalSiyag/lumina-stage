import { useEffect, useSyncExternalStore } from 'react';
import { estimateCostUsd, formatUsd, getGeminiState, subscribeGemini } from '../../shared/gemini';
import { RgbaCanvas } from '../components/RgbaCanvas';
import { useUi } from '../state/ui';
import { loadFullSample } from './anchorActions';
import { useAnchorFlow } from './anchorFlow';
import { triggerFileDownload } from './exportClient';
import { GenerationError } from './GenerationError';
import {
  applyLocalCellOperation,
  generateRepair,
  redoRepair,
  selectRepairCell,
  selectRepairStrip,
  undoRepair,
} from './repairActions';
import { useRepairFlow } from './repairFlow';
import { useRepairHistory } from './repairHistory';
import { previewCellMask, REPAIR_IMAGE_SIZE } from './repairRequest';
import { useSprite } from './spriteStore';
import { useStripFlow } from './stripFlow';
import { ensureSlice, sliceView } from './stripSlicing';

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

/**
 * Single-cell masked repair workbench:
 * - Select one sliced cell from any strip in the project
 * - Inspect the locally generated hard binary PNG mask (white only inside that cell, black outside)
 * - Apply deterministic local edits strictly inside the cell with shared Undo / Redo
 * - Send a real NB3 masked repair call (`base_image` + `mask` + transparent PNG) that fails atomically
 */
export function RepairStep() {
  const anchor = useSprite((state) => state.anchor);
  const strips = useSprite((state) => state.strips);
  const activeStripId = useSprite((state) => state.activeStripId);
  const setStep = useSprite((state) => state.setStep);

  useStripFlow((state) => state.slices);
  const sampleBusy = useAnchorFlow((state) => state.busy === 'sample-project');
  const sampleError = useAnchorFlow((state) => state.importError);

  const selectedStripId = useRepairFlow((state) => state.selectedStripId);
  const selectedCellIndex = useRepairFlow((state) => state.selectedCellIndex);
  const prompt = useRepairFlow((state) => state.prompt);
  const includeAnchor = useRepairFlow((state) => state.includeAnchor);
  const busy = useRepairFlow((state) => state.busy);
  const localError = useRepairFlow((state) => state.localError);
  const promptNotice = useRepairFlow((state) => state.promptNotice);
  const notice = useRepairFlow((state) => state.notice);
  const maskPreview = useRepairFlow((state) => state.maskPreview);
  const returned = useRepairFlow((state) => state.returned);
  const generation = useRepairFlow((state) => state.generation);
  const setPrompt = useRepairFlow((state) => state.setPrompt);
  const setIncludeAnchor = useRepairFlow((state) => state.setIncludeAnchor);
  const dismissLocalError = useRepairFlow((state) => state.dismissLocalError);
  const dismissNotice = useRepairFlow((state) => state.dismissNotice);
  const dismissFailure = useRepairFlow((state) => state.dismissFailure);

  const undoStack = useRepairHistory((state) => state.undoStack);
  const redoStack = useRepairHistory((state) => state.redoStack);

  const openKeyPanel = useUi((state) => state.openKeyPanel);
  const gemini = useSyncExternalStore(subscribeGemini, getGeminiState);

  // Ensure every strip in the project has a slice state when the Repair step opens.
  useEffect(() => {
    for (const strip of strips) void ensureSlice(strip.assetId);
  }, [strips]);

  const activeStrip =
    strips.find((entry) => entry.assetId === selectedStripId) ??
    strips.find((entry) => entry.assetId === activeStripId) ??
    strips[0] ??
    null;

  const slice = activeStrip ? sliceView(activeStrip.assetId) : null;
  const boxes = slice?.result?.boxes ?? [];
  const frames = slice?.frames ?? [];
  const frameHashes = slice?.frameHashes ?? [];

  const resolvedCellIndex =
    boxes.length === 0
      ? null
      : selectedCellIndex !== null && selectedCellIndex >= 0 && selectedCellIndex < boxes.length
        ? selectedCellIndex
        : 0;

  const selectedBox = resolvedCellIndex !== null ? (boxes[resolvedCellIndex] ?? null) : null;
  const selectedCellHash = resolvedCellIndex !== null ? (frameHashes[resolvedCellIndex] ?? '') : '';

  // Keep flow selection synced to a valid strip and single cell, then build the binary mask preview.
  useEffect(() => {
    if (!activeStrip) {
      if (selectedStripId !== null || selectedCellIndex !== null) {
        useRepairFlow.getState().setSelection(null, null);
      }
      return;
    }
    if (selectedStripId !== activeStrip.assetId || selectedCellIndex !== resolvedCellIndex) {
      useRepairFlow.getState().setSelection(activeStrip.assetId, resolvedCellIndex);
    }
    if (resolvedCellIndex !== null) {
      void previewCellMask(activeStrip.assetId, resolvedCellIndex);
    } else {
      useRepairFlow.setState({ maskPreview: null });
    }
  }, [activeStrip, selectedStripId, selectedCellIndex, resolvedCellIndex, boxes.length]);

  // Keyboard Undo / Redo shortcuts (Ctrl/Cmd+Z, Ctrl/Cmd+Shift+Z, Ctrl+Y).
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (isEditableTarget(event.target)) return;
      const mod = event.metaKey || event.ctrlKey;
      if (!mod || event.altKey) return;
      const key = event.key.toLowerCase();
      if (key === 'z' && !event.shiftKey) {
        if (useRepairHistory.getState().undoStack.length > 0) {
          event.preventDefault();
          undoRepair();
        }
      } else if ((key === 'z' && event.shiftKey) || key === 'y') {
        if (useRepairHistory.getState().redoStack.length > 0) {
          event.preventDefault();
          redoRepair();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  if (!activeStrip) {
    return (
      <section className="st-panel st-source" data-testid="step-repair" data-state="empty">
        <div className="st-sec-head">
          <span>SINGLE-CELL REPAIR</span>
          <span className="st-chip">No strip yet</span>
        </div>
        <div data-testid="repair-empty">
          <p className="st-text">
            Import a sample or uploaded strip first, or load the full sample sprite project to inspect hard binary masks,
            test local single-cell edits with exact byte Undo, or run a masked Nano Banana 3 repair.
          </p>
          {sampleError && (
            <p className="st-banner error" role="alert" data-testid="repair-sample-error">
              {sampleError}
            </p>
          )}
          <div className="st-row">
            <button
              type="button"
              className="st-btn-accent lg"
              data-testid="repair-load-sample"
              disabled={sampleBusy}
              onClick={() => void loadFullSample()}
            >
              {sampleBusy ? 'Building sample project…' : 'Load sample sprite project'}
            </button>
            <button
              type="button"
              className="st-btn lg"
              data-testid={anchor ? 'repair-go-to-strips' : 'repair-go-to-anchor'}
              onClick={() => setStep(anchor ? 'strips' : 'anchor')}
            >
              {anchor ? 'Go to Strips' : 'Go to Anchor'}
            </button>
          </div>
        </div>
      </section>
    );
  }

  const running = generation.status === 'running';
  const workLocked = running || busy !== null || gemini.inFlight;
  const useAnchorRef = Boolean(anchor && includeAnchor);
  const referenceCount = useAnchorRef ? 3 : 2;
  const estimatedUsd = estimateCostUsd({ imageSize: REPAIR_IMAGE_SIZE, referenceCount });
  const activeMask =
    maskPreview &&
    maskPreview.stripAssetId === activeStrip.assetId &&
    maskPreview.stripHash === activeStrip.hash &&
    maskPreview.cellIndex === resolvedCellIndex
      ? maskPreview
      : null;

  const lastHistory = undoStack.length > 0 ? undoStack[undoStack.length - 1]! : null;
  const maskBoxAttr = selectedBox ? `${selectedBox.x},${selectedBox.y},${selectedBox.w},${selectedBox.h}` : '';

  return (
    <div
      className="st-repair-step"
      data-testid="step-repair"
      data-state="ready"
      data-strip-id={activeStrip.assetId}
      data-cell-index={resolvedCellIndex !== null ? String(resolvedCellIndex) : ''}
    >
      {strips.length > 1 && (
        <section className="st-panel st-repair-strips" aria-label="Choose strip to repair" data-testid="repair-strip-list">
          <div className="st-sec-head">
            <span>SOURCE STRIP</span>
            <span className="st-hint">Pick which strip to mask</span>
          </div>
          <div className="st-row">
            {strips.map((strip) => {
              const isSelected = strip.assetId === activeStrip.assetId;
              return (
                <button
                  key={strip.assetId}
                  type="button"
                  className={`st-btn${isSelected ? ' active' : ''}`}
                  aria-pressed={isSelected}
                  disabled={workLocked}
                  data-testid={`repair-strip-pick-${strip.assetId}`}
                  data-active={isSelected ? 'true' : 'false'}
                  onClick={() => void selectRepairStrip(strip.assetId)}
                >
                  {strip.label} · {strip.image.width} × {strip.image.height}
                </button>
              );
            })}
          </div>
        </section>
      )}

      <div className="st-repair-grid">
        <div className="st-repair-workbench">
          <section className="st-panel st-source" aria-label="Select one cell on the strip">
            <div className="st-sec-head">
              <span>1 · SELECT ONE CELL</span>
              <span className="st-mono st-hint" data-testid="repair-selected-cell">
                {selectedBox && resolvedCellIndex !== null
                  ? `Cell #${resolvedCellIndex + 1} · (${selectedBox.x}, ${selectedBox.y}) · ${selectedBox.w} × ${selectedBox.h} px`
                  : 'Waiting for sliced cells'}
              </span>
            </div>

            {(!slice || slice.state === 'running') && (
              <div className="st-progress" role="status" data-testid="repair-slicing">
                <span className="st-spinner" aria-hidden="true" />
                Slicing strip cells…
              </div>
            )}

            {frames.length > 0 && (
              <div className="st-repair-cells" data-testid="repair-cells" data-count={frames.length}>
                {frames.map((frame, index) => {
                  const box = boxes[index];
                  if (!box) return null;
                  const isSelected = index === resolvedCellIndex;
                  const hash = frameHashes[index] ?? '';
                  return (
                    <button
                      key={index}
                      type="button"
                      className={`st-repair-cell${isSelected ? ' selected' : ''}`}
                      aria-pressed={isSelected}
                      disabled={workLocked}
                      data-testid={`repair-cell-${index}`}
                      data-selected={isSelected ? 'true' : 'false'}
                      data-hash={hash}
                      data-box={`${box.x},${box.y},${box.w},${box.h}`}
                      onClick={() => void selectRepairCell(activeStrip.assetId, index)}
                    >
                      <span className="st-checker st-repair-cell-art">
                        <RgbaCanvas
                          image={frame}
                          label={`Cell ${index + 1}, ${frame.width} by ${frame.height} pixels`}
                          testId={`repair-cell-canvas-${index}`}
                          className="st-repair-cell-canvas"
                        />
                      </span>
                      <span className="st-mono st-fine">
                        Cell #{index + 1} · {box.w} × {box.h}
                      </span>
                      <span className="st-mono st-repair-cell-hash" title={hash}>
                        {hash ? `${hash.slice(0, 10)}…` : '—'}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}

            <div className="st-checker st-strip-stage" data-testid="repair-strip-stage">
              <div className="st-strip-frame">
                <RgbaCanvas
                  image={activeStrip.image}
                  label={`Strip ${activeStrip.label}, ${activeStrip.image.width} by ${activeStrip.image.height} pixels`}
                  testId="repair-strip-canvas"
                  className="st-strip-canvas"
                />
                {boxes.length > 0 && (
                  <svg
                    className="st-repair-boxes"
                    viewBox={`0 0 ${activeStrip.image.width} ${activeStrip.image.height}`}
                    preserveAspectRatio="none"
                    data-testid="repair-strip-boxes"
                  >
                    {boxes.map((box, index) => {
                      const isSelected = index === resolvedCellIndex;
                      return (
                        <g
                          key={index}
                          className={`st-repair-box-group${isSelected ? ' selected' : ''}`}
                          onClick={() => {
                            if (!workLocked) void selectRepairCell(activeStrip.assetId, index);
                          }}
                        >
                          <rect
                            x={box.x}
                            y={box.y}
                            width={box.w}
                            height={box.h}
                            vectorEffect="non-scaling-stroke"
                            className={`st-repair-box${isSelected ? ' selected' : ''}`}
                            data-testid={`repair-box-${index}`}
                            data-selected={isSelected ? 'true' : 'false'}
                          />
                        </g>
                      );
                    })}
                  </svg>
                )}
              </div>
            </div>

            {boxes.length === 0 && slice?.state === 'ready' && (
              <div className="st-banner warn" role="status" data-testid="repair-no-cells">
                <p>This strip has no sliced cells yet. Add boxes in Slice and align first.</p>
                <div className="st-row">
                  <button type="button" className="st-btn" onClick={() => setStep('slice')}>
                    Open Slice and align
                  </button>
                </div>
              </div>
            )}
          </section>

          <section
            className="st-panel st-source"
            aria-label="Hard single-cell binary mask"
            data-testid="repair-mask-panel"
            data-binary={activeMask?.inspection.isBinary ? 'true' : 'false'}
            data-exact-rect={activeMask?.inspection.isExactRectangle ? 'true' : 'false'}
            data-hash={activeMask?.hash ?? ''}
          >
            <div className="st-sec-head">
              <span>2 · HARD BINARY MASK</span>
              <span className="st-chip ok">
                {activeMask?.inspection.isExactRectangle ? 'Exact binary PNG' : 'Preparing mask…'}
              </span>
            </div>
            <p className="st-fine">
              Generated locally at the strip&apos;s exact pixel size: pure white (#ffffff) inside the selected cell only,
              pure black (#000000) everywhere outside, with zero antialiased edge pixels.
            </p>
            <div className="st-repair-mask-stage">
              {activeMask ? (
                <RgbaCanvas
                  image={activeMask.image}
                  label={`Hard binary mask for cell ${(resolvedCellIndex ?? 0) + 1}, ${activeMask.image.width} by ${activeMask.image.height} pixels`}
                  testId="repair-mask-canvas"
                  className="st-strip-canvas"
                />
              ) : (
                <p className="st-fine st-mono" data-testid="repair-mask-pending">
                  Select a cell to build its binary mask.
                </p>
              )}
            </div>
            {activeMask && (
              <dl className="st-meta st-anchor-meta" data-testid="repair-mask-meta">
                <dt>Dimensions</dt>
                <dd className="st-mono" data-testid="repair-mask-size">
                  {activeMask.inspection.width} × {activeMask.inspection.height} px (matches strip)
                </dd>
                <dt>White cell</dt>
                <dd className="st-mono" data-testid="repair-mask-box">
                  x={activeMask.box.x}, y={activeMask.box.y}, w={activeMask.box.w}, h={activeMask.box.h} (
                  {activeMask.inspection.whitePixels.toLocaleString('en-US')} px)
                </dd>
                <dt>Pixel values</dt>
                <dd className="st-mono" data-testid="repair-mask-values">
                  {activeMask.inspection.isBinary ? '2 unique values (white + black)' : 'Invalid mask'} ·{' '}
                  {activeMask.inspection.invalidPixels} antialiased
                </dd>
                <dt>Mask SHA-256</dt>
                <dd className="st-mono" title={activeMask.hash} data-testid="repair-mask-hash">
                  {activeMask.hash.slice(0, 16)}…
                </dd>
              </dl>
            )}
          </section>

          <section className="st-panel st-source" aria-label="Local cell edits and undo history" data-testid="repair-local-tools">
            <div className="st-sec-head">
              <span>LOCAL CELL TOOLS &amp; SHARED UNDO</span>
              <span className="st-mono st-hint" data-testid="repair-history-status">
                Undo {undoStack.length} · Redo {redoStack.length}
                {lastHistory ? ` · Last: ${lastHistory.label}` : ''}
              </span>
            </div>
            <p className="st-fine">
              Every local edit and committed repair is restricted to the selected cell rectangle and recorded in one shared
              local undo history. Undoing restores exact pre-edit RGBA bytes, cell geometry, and selection.
            </p>
            <div className="st-row">
              <button
                type="button"
                className="st-btn"
                data-testid="repair-local-flip-h"
                disabled={workLocked || resolvedCellIndex === null}
                onClick={() => {
                  if (resolvedCellIndex !== null) {
                    void applyLocalCellOperation(
                      activeStrip.assetId,
                      resolvedCellIndex,
                      { kind: 'flip-h' },
                      `Flip cell #${resolvedCellIndex + 1} horizontally`,
                    );
                  }
                }}
              >
                Flip cell horizontally
              </button>
              <button
                type="button"
                className="st-btn"
                data-testid="repair-local-nudge-left"
                disabled={workLocked || resolvedCellIndex === null}
                onClick={() => {
                  if (resolvedCellIndex !== null) {
                    void applyLocalCellOperation(
                      activeStrip.assetId,
                      resolvedCellIndex,
                      { kind: 'shift', dx: -4, dy: 0 },
                      `Nudge cell #${resolvedCellIndex + 1} left 4 px`,
                    );
                  }
                }}
              >
                ← 4 px
              </button>
              <button
                type="button"
                className="st-btn"
                data-testid="repair-local-nudge-right"
                disabled={workLocked || resolvedCellIndex === null}
                onClick={() => {
                  if (resolvedCellIndex !== null) {
                    void applyLocalCellOperation(
                      activeStrip.assetId,
                      resolvedCellIndex,
                      { kind: 'shift', dx: 4, dy: 0 },
                      `Nudge cell #${resolvedCellIndex + 1} right 4 px`,
                    );
                  }
                }}
              >
                → 4 px
              </button>
              <button
                type="button"
                className="st-btn"
                data-testid="repair-local-nudge-up"
                disabled={workLocked || resolvedCellIndex === null}
                onClick={() => {
                  if (resolvedCellIndex !== null) {
                    void applyLocalCellOperation(
                      activeStrip.assetId,
                      resolvedCellIndex,
                      { kind: 'shift', dx: 0, dy: -4 },
                      `Nudge cell #${resolvedCellIndex + 1} up 4 px`,
                    );
                  }
                }}
              >
                ↑ 4 px
              </button>
              <button
                type="button"
                className="st-btn"
                data-testid="repair-local-nudge-down"
                disabled={workLocked || resolvedCellIndex === null}
                onClick={() => {
                  if (resolvedCellIndex !== null) {
                    void applyLocalCellOperation(
                      activeStrip.assetId,
                      resolvedCellIndex,
                      { kind: 'shift', dx: 0, dy: 4 },
                      `Nudge cell #${resolvedCellIndex + 1} down 4 px`,
                    );
                  }
                }}
              >
                ↓ 4 px
              </button>
              <button
                type="button"
                className="st-btn"
                data-testid="repair-local-clean-alpha"
                disabled={workLocked || resolvedCellIndex === null}
                onClick={() => {
                  if (resolvedCellIndex !== null) {
                    void applyLocalCellOperation(
                      activeStrip.assetId,
                      resolvedCellIndex,
                      { kind: 'clean-alpha' },
                      `Clean faint alpha in cell #${resolvedCellIndex + 1}`,
                    );
                  }
                }}
              >
                Clean faint alpha
              </button>
            </div>
            <div className="st-row">
              <button
                type="button"
                className="st-btn-accent"
                data-testid="repair-undo"
                data-depth={undoStack.length}
                disabled={workLocked || undoStack.length === 0}
                onClick={() => undoRepair()}
              >
                Undo{undoStack.length > 0 ? ` (${undoStack.length})` : ''}
              </button>
              <button
                type="button"
                className="st-btn"
                data-testid="repair-redo"
                data-depth={redoStack.length}
                disabled={workLocked || redoStack.length === 0}
                onClick={() => redoRepair()}
              >
                Redo{redoStack.length > 0 ? ` (${redoStack.length})` : ''}
              </button>
              {selectedCellHash && (
                <span className="st-mono st-fine" data-testid="repair-selected-hash" title={selectedCellHash}>
                  Cell RGBA: {selectedCellHash.slice(0, 14)}…
                </span>
              )}
            </div>
            {localError && (
              <div className="st-banner error" role="alert" data-testid="repair-local-error">
                <p>{localError}</p>
                <div className="st-row">
                  <button type="button" className="st-btn" onClick={dismissLocalError}>
                    Dismiss
                  </button>
                </div>
              </div>
            )}
            {notice && (
              <div className="st-banner" role="status" data-testid="repair-notice">
                <p>{notice}</p>
                <div className="st-row">
                  <button type="button" className="st-btn" onClick={dismissNotice}>
                    Dismiss
                  </button>
                </div>
              </div>
            )}
          </section>
        </div>

        <aside className="st-repair-sidebar" aria-label="Masked repair with Nano Banana 3">
          <section className="st-panel st-source" data-testid="repair-form">
            <div className="st-sec-head">
              <span>3 · MASKED REPAIR (NB3)</span>
              <span className="st-chip">One call · no retry</span>
            </div>
            <p className="st-fine">
              Sends the strip as <code className="st-mono">base_image</code> and the hard binary cell mask as{' '}
              <code className="st-mono">mask</code> for a transparent PNG output. On any failure, every strip pixel, frame,
              and undo entry stays untouched.
            </p>

            <label className="st-label" htmlFor="st-repair-prompt">
              <span>Repair instruction for cell #{(resolvedCellIndex ?? 0) + 1}</span>
            </label>
            <textarea
              id="st-repair-prompt"
              className="st-input st-textarea"
              rows={4}
              data-testid="repair-prompt"
              disabled={running}
              value={prompt}
              onChange={(event) => setPrompt(event.target.value)}
            />

            {anchor && (
              <label className="st-check">
                <input
                  type="checkbox"
                  data-testid="repair-include-anchor"
                  disabled={running}
                  checked={includeAnchor}
                  onChange={(event) => setIncludeAnchor(event.target.checked)}
                />
                <span>Include approved anchor as identity reference</span>
              </label>
            )}

            <dl
              className="st-meta st-anchor-meta"
              data-testid="repair-request"
              data-size={REPAIR_IMAGE_SIZE}
              data-background="transparent"
              data-references={referenceCount}
              data-cell-index={resolvedCellIndex !== null ? String(resolvedCellIndex) : ''}
              data-mask-box={maskBoxAttr}
            >
              <dt>Output</dt>
              <dd className="st-mono">{REPAIR_IMAGE_SIZE} · transparent PNG</dd>
              <dt>Inputs</dt>
              <dd className="st-mono">
                base_image (strip) + mask (cell #{(resolvedCellIndex ?? 0) + 1})
                {useAnchorRef ? ' + anchor' : ''}
              </dd>
              <dt>Est. cost</dt>
              <dd className="st-mono" data-testid="repair-cost">
                about {formatUsd(estimatedUsd)} ({referenceCount} refs · $0 on failure)
              </dd>
            </dl>

            <div className="st-row">
              <button
                type="button"
                className="st-btn-accent lg"
                data-testid="repair-generate"
                disabled={workLocked || resolvedCellIndex === null || !selectedBox}
                onClick={() => void generateRepair()}
              >
                {running
                  ? 'Sending masked repair…'
                  : `Repair cell #${(resolvedCellIndex ?? 0) + 1} · about ${formatUsd(estimatedUsd)}`}
              </button>
            </div>

            {promptNotice && (
              <p className="st-banner warn" role="status" data-testid="repair-prompt-notice">
                {promptNotice}
              </p>
            )}

            {running && (
              <div className="st-progress" role="status" data-testid="repair-generating">
                <span className="st-spinner" aria-hidden="true" />
                Waiting for Google Nano Banana 3 (one call, no automatic retry)…
              </div>
            )}

            {generation.failure && (
              <GenerationError
                prefix="repair"
                failure={generation.failure}
                kept="Your original strip, sliced frames, clips, and undo history were not changed."
                fallback={{
                  label: 'Use local cell tools instead',
                  disabled: workLocked,
                  onUse: dismissFailure,
                }}
                onOpenKey={openKeyPanel}
                onDismiss={dismissFailure}
              />
            )}
            {returned && (
              <div className="st-row">
                <button
                  type="button"
                  className="st-btn"
                  data-testid="repair-generate-returned"
                  onClick={() => triggerFileDownload({ name: 'repair-returned.png', mime: returned.mimeType, bytes: returned.bytes })}
                >
                  Download what Google returned ({returned.width}×{returned.height})
                </button>
              </div>
            )}
          </section>
        </aside>
      </div>
    </div>
  );
}
