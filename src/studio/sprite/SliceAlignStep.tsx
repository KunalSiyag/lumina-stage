import { useEffect } from 'react';
import { AlignmentPanel } from './AlignmentPanel';
import { BoxEditorPanel } from './BoxEditorPanel';
import { ClipsPanel } from './ClipsPanel';
import { openStripInEditor } from './editorActions';
import { useEditorFlow } from './editorFlow';
import { useSprite } from './spriteStore';
import { useStripFlow } from './stripFlow';
import { ensureSlice, sliceView } from './stripSlicing';

/** Slice and align step: manual box editor, multi-clip management (including 1-frame clips), and shared alignment. */
export function SliceAlignStep() {
  const anchor = useSprite((state) => state.anchor);
  const strips = useSprite((state) => state.strips);
  const activeStripId = useSprite((state) => state.activeStripId);
  const clips = useSprite((state) => state.clips);
  const setStep = useSprite((state) => state.setStep);
  const slices = useStripFlow((state) => state.slices);

  const target = useEditorFlow((state) => state.target);
  const hydrated = useEditorFlow((state) => state.hydrated);
  const error = useEditorFlow((state) => state.error);
  const notice = useEditorFlow((state) => state.notice);
  const dismissError = useEditorFlow((state) => state.dismissError);
  const dismissNotice = useEditorFlow((state) => state.dismissNotice);
  const loadTarget = useEditorFlow((state) => state.loadTarget);

  useEffect(() => {
    for (const strip of strips) void ensureSlice(strip.assetId);
  }, [strips]);

  // Keep the editor synced to the active strip once sliced, without discarding deliberate edits or empty drafts.
  useEffect(() => {
    if (!anchor) return;
    if (target) {
      const stripExists = strips.some((strip) => strip.assetId === target.stripAssetId);
      const clipExists = target.kind !== 'clip' || clips.some((clip) => clip.id === target.clipId);
      const matchesActive = target.kind === 'clip' || !activeStripId || target.stripAssetId === activeStripId;
      if (stripExists && clipExists && matchesActive) {
        if (target.kind === 'strip' && !hydrated) {
          const view = sliceView(target.stripAssetId);
          if (view?.state === 'ready' && view.result) {
            loadTarget(target, view.result.boxes, true);
          }
        }
        return;
      }
    }
    const fallbackStripId = activeStripId ?? strips[0]?.assetId ?? null;
    if (!fallbackStripId) {
      if (target !== null) loadTarget(null, [], true);
      return;
    }
    const view = sliceView(fallbackStripId);
    loadTarget({ kind: 'strip', stripAssetId: fallbackStripId }, view?.result?.boxes ?? [], view?.state === 'ready');
  }, [anchor, strips, activeStripId, clips, slices, target, hydrated, loadTarget]);

  if (!anchor) {
    return (
      <section className="st-panel st-source" data-testid="step-slice" data-state="needs-anchor">
        <div className="st-sec-head">
          <span>SLICE AND ALIGN</span>
        </div>
        <p className="st-text" data-testid="slice-need-anchor">
          Approve an anchor first. Alignment scales every clip to the anchor&apos;s visible height so all clips match.
        </p>
        <div className="st-row">
          <button type="button" className="st-btn-accent" data-testid="slice-back-to-anchor" onClick={() => setStep('anchor')}>
            Go to the anchor step
          </button>
        </div>
      </section>
    );
  }

  return (
    <div className="st-slice-step" data-testid="step-slice" data-state="ready">
      {error && (
        <div className="st-banner error" role="alert" data-testid="editor-error">
          <p>{error}</p>
          <div className="st-row">
            <button type="button" className="st-btn" data-testid="editor-error-dismiss" onClick={dismissError}>
              Dismiss
            </button>
          </div>
        </div>
      )}
      {notice && (
        <p className="st-banner" role="status" data-testid="editor-notice">
          {notice}{' '}
          <button type="button" className="st-btn" data-testid="editor-notice-dismiss" onClick={dismissNotice}>
            Dismiss
          </button>
        </p>
      )}

      {strips.length > 0 ? (
        <div className="st-editor-strip-bar" data-testid="editor-strip-bar">
          <span className="st-fine">Source strips:</span>
          <ul className="st-strip-list" aria-label="Choose a strip to edit">
            {strips.map((strip) => {
              const view = sliceView(strip.assetId);
              const isTarget = target?.kind === 'strip' && target.stripAssetId === strip.assetId;
              return (
                <li key={strip.assetId}>
                  <button
                    type="button"
                    className="st-strip-item"
                    aria-pressed={isTarget}
                    data-testid={`editor-strip-pick-${strip.assetId}`}
                    data-active={isTarget ? 'true' : 'false'}
                    data-status={view?.result?.status ?? view?.state ?? 'pending'}
                    onClick={() => void openStripInEditor(strip.assetId)}
                  >
                    <span className="st-strip-item-label">{strip.label}</span>
                    <span className="st-mono st-fine">
                      {strip.image.width} × {strip.image.height}
                      {view?.result ? ` · ${view.result.message}` : ''}
                      {view?.mode === 'manual' ? ' · manual' : ''}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
          <button type="button" className="st-btn" data-testid="slice-go-to-strips" onClick={() => setStep('strips')}>
            Import another strip
          </button>
        </div>
      ) : (
        <section className="st-panel st-source" data-testid="slice-no-strips">
          <div className="st-sec-head">
            <span>NO STRIPS YET</span>
          </div>
          <p className="st-text">
            Import or generate a strip in the Strips step to edit frame boxes, or create a single-frame clip directly from your approved anchor or a PNG upload below.
          </p>
          <div className="st-row">
            <button type="button" className="st-btn-accent" data-testid="slice-go-to-strips" onClick={() => setStep('strips')}>
              Go to the strips step
            </button>
          </div>
        </section>
      )}

      <BoxEditorPanel />

      <div className="st-slice-bottom">
        <ClipsPanel />
        <AlignmentPanel />
      </div>
    </div>
  );
}
