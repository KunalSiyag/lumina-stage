import '../sprite/sprite.css';
import { useEffect } from 'react';
import { PageHeader } from '../components/PageHeader';
import { useLibrary } from '../library/libraryStore';
import { openSavedProject, useProjectPersistence } from '../library/projectActions';
import { hrefFor } from '../router';
import { AnchorStep } from '../sprite/AnchorStep';
import { CostLedgerPanel } from '../sprite/CostLedgerPanel';
import { ExportStep } from '../sprite/ExportStep';
import { PreviewStep } from '../sprite/PreviewStep';
import { ProjectBar } from '../sprite/ProjectBar';
import { RepairStep } from '../sprite/RepairStep';
import { SliceAlignStep } from '../sprite/SliceAlignStep';
import { useSprite } from '../sprite/spriteStore';
import { StripStep } from '../sprite/StripStep';
import { WizardSteps } from '../sprite/WizardSteps';

/** The Sprite Generator wizard. Each step reads and writes the one project in `useSprite`. */
export function SpriteWizardPage({ projectId }: { projectId?: string }) {
  const openId = useSprite((state) => state.projectId);
  const step = useSprite((state) => state.step);
  const saved = useSprite((state) => state.saved);

  const bootstrapped = useProjectPersistence((state) => state.bootstrapped);
  const loading = useProjectPersistence((state) => state.loading);
  const saving = useProjectPersistence((state) => state.saving);
  const error = useProjectPersistence((state) => state.error);
  const notice = useProjectPersistence((state) => state.notice);
  const noticeProjectId = useProjectPersistence((state) => state.noticeProjectId);
  const missingAssetIds = useProjectPersistence((state) => state.missingAssetIds);
  const routeMissingId = useProjectPersistence((state) => state.routeMissingId);
  const dismissNotice = useProjectPersistence((state) => state.dismissNotice);
  const dismissError = useProjectPersistence((state) => state.dismissError);
  const inLibrary = useLibrary((state) => Boolean(projectId && state.items.some((item) => item.id === projectId)));

  // Reopen a saved project when a hash link targets `#/sprites/<projectId>` after boot.
  useEffect(() => {
    if (!bootstrapped || !projectId || projectId === openId || loading || saving || routeMissingId === projectId) return;
    void openSavedProject(projectId, { makeActive: true });
  }, [bootstrapped, projectId, openId, loading, saving, routeMissingId]);

  const showRouteNotice = Boolean(projectId && projectId !== openId && !loading && (!inLibrary || routeMissingId === projectId));
  const showSaveNotice = Boolean(saved && notice && noticeProjectId === openId);

  return (
    <div data-testid="page-sprites">
      <PageHeader
        crumb
        heading="Sprite Generator"
        lead="Design a character, generate animation strips, slice and align the frames, then export game-ready files. Start from a sample or an upload and nothing needs a key."
      />
      {loading && projectId && projectId !== openId && (
        <div className="st-progress" role="status" data-testid="sprite-route-loading">
          <span className="st-spinner" aria-hidden="true" />
          Opening saved project <code className="st-mono">{projectId}</code>…
        </div>
      )}
      {showRouteNotice && (
        <div className="st-banner" role="status" data-testid="sprite-route-notice">
          <p>
            The link names project <code className="st-mono" data-testid="tool-project-id">{projectId}</code>, which is not saved in this browser. Saved projects reopen from
            the <a href={hrefFor('/library')}>Project Library</a>. The project in progress is shown below.
          </p>
        </div>
      )}
      {error && (
        <div className="st-banner error" role="alert" data-testid="sprite-save-error">
          <p>{error}</p>
          <div className="st-row">
            <button type="button" className="st-btn" data-testid="sprite-save-error-dismiss" onClick={dismissError}>
              Dismiss
            </button>
          </div>
        </div>
      )}
      {showSaveNotice && (
        <div className="st-banner" role="status" data-testid="sprite-save-notice">
          <p>
            {notice} <a href={hrefFor('/library')}>Open Project Library</a>
          </p>
          <div className="st-row">
            <button type="button" className="st-btn" data-testid="sprite-save-notice-dismiss" onClick={dismissNotice}>
              Dismiss
            </button>
          </div>
        </div>
      )}
      {missingAssetIds.length > 0 && (
        <div className="st-banner error" role="alert" data-testid="sprite-missing-assets">
          <p>
            Some saved images for this project were missing from browser storage ({missingAssetIds.length}):{' '}
            <code className="st-mono">{missingAssetIds.join(', ')}</code>.
          </p>
        </div>
      )}
      <ProjectBar />
      <WizardSteps />
      {step === 'anchor' && <AnchorStep />}
      {step === 'strips' && <StripStep />}
      {step === 'slice' && <SliceAlignStep />}
      {step === 'preview' && <PreviewStep />}
      {step === 'repair' && <RepairStep />}
      {step === 'export' && <ExportStep />}
      <CostLedgerPanel />
    </div>
  );
}
