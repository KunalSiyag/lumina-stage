import { AnchorPreview } from './AnchorPreview';
import { AnchorSources } from './AnchorSources';

export function AnchorStep() {
  return (
    <div className="st-anchor" data-testid="step-anchor">
      <AnchorSources />
      <AnchorPreview />
    </div>
  );
}
