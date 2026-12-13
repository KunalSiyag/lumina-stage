import { useSprite } from './spriteStore';
import { WIZARD_STEPS } from './steps';

export function WizardSteps() {
  const step = useSprite((state) => state.step);
  const setStep = useSprite((state) => state.setStep);
  const approved = useSprite((state) => state.anchor !== null);

  return (
    <ol className="st-steps" aria-label="Sprite Generator steps" data-testid="wizard-steps">
      {WIZARD_STEPS.map((entry, index) => {
        const current = entry.id === step;
        const done = entry.id === 'anchor' && approved;
        const state = current ? 'current' : entry.ready ? 'available' : 'upcoming';
        return (
          <li key={entry.id} className="st-step" data-testid={`wizard-step-${entry.id}`} data-state={state} data-done={done ? 'true' : 'false'}>
            {entry.ready ? (
              <button type="button" className="st-step-body" aria-current={current ? 'step' : undefined} onClick={() => setStep(entry.id)}>
                <span className="st-step-num">{done ? '✓' : index + 1}</span>
                {entry.label}
              </button>
            ) : (
              <span className="st-step-body" aria-disabled="true" title="This step is not built yet">
                <span className="st-step-num">{index + 1}</span>
                {entry.label}
              </span>
            )}
          </li>
        );
      })}
    </ol>
  );
}
