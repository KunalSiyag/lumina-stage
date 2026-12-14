import '../sprite/sprite.css';
import { PageHeader } from '../components/PageHeader';
import { AnchorStep } from '../sprite/AnchorStep';
import { PreviewStep } from '../sprite/PreviewStep';
import { ProjectBar } from '../sprite/ProjectBar';
import { SliceAlignStep } from '../sprite/SliceAlignStep';
import { useSprite } from '../sprite/spriteStore';
import { StripStep } from '../sprite/StripStep';
import { WizardSteps } from '../sprite/WizardSteps';

/** The Sprite Generator wizard. Each step reads and writes the one project in `useSprite`. */
export function SpriteWizardPage({ projectId }: { projectId?: string }) {
  const openId = useSprite((state) => state.projectId);
  const step = useSprite((state) => state.step);

  return (
    <div data-testid="page-sprites">
      <PageHeader
        crumb
        heading="Sprite Generator"
        lead="Design a character, generate animation strips, slice and align the frames, then export game-ready files. Start from a sample or an upload and nothing needs a key."
      />
      {projectId && projectId !== openId && (
        <div className="st-banner" role="status" data-testid="sprite-route-notice">
          <p>
            The link names project <code className="st-mono" data-testid="tool-project-id">{projectId}</code>, which is not open in this tab. Saved projects reopen from
            the Project Library. The project in progress is shown below.
          </p>
        </div>
      )}
      <ProjectBar />
      <WizardSteps />
      {step === 'anchor' && <AnchorStep />}
      {step === 'strips' && <StripStep />}
      {step === 'slice' && <SliceAlignStep />}
      {step === 'preview' && <PreviewStep />}
    </div>
  );
}
