import { useEffect } from 'react';
import { useSprite } from './spriteStore';
import { StripSources } from './StripSources';
import { StripWorkbench } from './StripWorkbench';
import { ensureSlice } from './stripSlicing';

/** Needs the approved anchor first: every strip request carries it as the identity reference. */
export function StripStep() {
  const anchor = useSprite((state) => state.anchor);
  const strips = useSprite((state) => state.strips);
  const setStep = useSprite((state) => state.setStep);

  useEffect(() => {
    for (const strip of strips) void ensureSlice(strip.assetId);
  }, [strips]);

  if (!anchor) {
    return (
      <section className="st-panel st-source" data-testid="step-strips" data-state="needs-anchor">
        <div className="st-sec-head">
          <span>STRIPS</span>
        </div>
        <p className="st-text" data-testid="strips-need-anchor">
          Approve an anchor first. Every strip uses it as the identity reference, so the strips step starts once the character is settled.
        </p>
        <div className="st-row">
          <button type="button" className="st-btn-accent" data-testid="strips-back-to-anchor" onClick={() => setStep('anchor')}>
            Go to the anchor step
          </button>
        </div>
      </section>
    );
  }

  return (
    <div className="st-anchor st-strips" data-testid="step-strips" data-state="ready">
      <StripSources />
      <StripWorkbench />
    </div>
  );
}
