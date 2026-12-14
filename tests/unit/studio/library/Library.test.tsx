import 'fake-indexeddb/auto';
import { Blob as NodeBlob } from 'node:buffer';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deleteStudioDatabase, getActiveProjectId, listProjects } from '../../../../src/shared/store';
import { App } from '../../../../src/studio/App';
import { ProjectChooser } from '../../../../src/studio/components/ProjectChooser';
import { readAssetHashes, readProjects, resolveArenaClips, type ChosenSpriteProject } from '../../../../src/studio/library';
import { registerShellAutomation } from '../../../../src/studio/shell';
import { useSprite } from '../../../../src/studio/sprite/spriteStore';
import { inProcessPipelineClient } from '../../../fixtures/pipeline-worker';
import { resetStudio } from '../helpers';
import { stubCanvas, stubFetch } from '../sprite/wizardHelpers';

vi.mock('../../../../src/shared/pipeline/workers', async () => {
  const actual = await vi.importActual<typeof import('../../../../src/shared/pipeline/workers')>(
    '../../../../src/shared/pipeline/workers',
  );
  return { ...actual, createPipelineClient: () => inProcessPipelineClient() };
});

type Studio = {
  ready: boolean;
  route: { name: string; path: string; params: Record<string, string> };
  project: { id: string; name: string; clipCount: number; frameCount: number; saved: boolean };
  library: {
    status: string;
    count: number;
    activeProjectId: string | null;
    projects: Array<{ id: string; name: string; clipCount: number; frameCount: number; thumbnailBytes: number; active: boolean }>;
  };
  sprite: {
    step: string;
    projectId: string;
    name: string;
    anchor: { approved: { assetId: string; hash: string; width: number; height: number } | null };
    strip: { sources: Array<{ assetId: string; hash: string; width: number; height: number }> };
    align: {
      cell: { w: number; h: number } | null;
      pivot: { x: number; y: number };
      horizontal: string;
      scaleReference: string;
      padding: number;
      baselineOffset: number;
    };
    clips: Array<{
      id: string;
      name: string;
      fps: number;
      loop: boolean;
      boxes: Array<{ x: number; y: number; w: number; h: number }>;
      manualBoxes: Array<{ x: number; y: number; w: number; h: number }> | null;
      frameHashes: string[];
      frameAssetIds: string[];
    }>;
    preview: {
      clip: string | null;
      clipId: string | null;
      frameIndex: number;
      frameCount: number;
      frameHash: string | null;
      fps: number;
      loop: boolean;
    };
  };
  read: {
    projects: () => ReturnType<typeof readProjects>;
    assetHashes: (id: string) => ReturnType<typeof readAssetHashes>;
    activeProjectId: () => Promise<string | null>;
  };
};

const studio = () => (window as unknown as { __studio: Studio }).__studio;

async function goto(hash: string) {
  await act(async () => {
    window.location.hash = hash;
    await new Promise((resolve) => setTimeout(resolve, 25));
  });
}

function stubObjectUrls() {
  let seq = 0;
  const revoked: string[] = [];
  vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:test-thumb-${++seq}`);
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url) => {
    revoked.push(url);
  });
  return revoked;
}

beforeEach(async () => {
  // fake-indexeddb clones with Node's structuredClone, which preserves Node's native Blob byte-for-byte.
  vi.stubGlobal('Blob', NodeBlob);
  await deleteStudioDatabase();
  resetStudio();
  stubCanvas();
  stubObjectUrls();
  registerShellAutomation();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('Project Library and Sprite Generator persistence', () => {
  it('saves two distinct sample projects, lists real thumbnails, deletes only the disposable one, and reopens the kept project (VAL-HUB-006)', async () => {
    const { googleCalls } = stubFetch();
    window.location.hash = '#/sprites';
    render(<App />);
    await waitFor(() => expect(studio().ready).toBe(true));

    // Save Project 1: Contract Hub Project
    await userEvent.click(screen.getByTestId('anchor-sample-project'));
    await waitFor(() => expect(studio().project.clipCount).toBe(3), { timeout: 20_000 });

    const nameInput = screen.getByTestId('sprite-name');
    await userEvent.clear(nameInput);
    await userEvent.type(nameInput, 'Contract Hub Project');

    const hubProjectId = studio().project.id;
    expect(studio().project.saved).toBe(false);
    await userEvent.click(screen.getByTestId('sprite-save'));
    await waitFor(() => expect(studio().project.saved).toBe(true));
    expect(screen.getByTestId('sprite-save-status')).toHaveTextContent('Saved');
    expect(screen.getByTestId('sprite-save-notice')).toHaveTextContent('Contract Hub Project');

    // Start over and save Project 2: Disposable Test Project (must get fresh IDs and not collide)
    await userEvent.click(screen.getByTestId('sprite-reset'));
    expect(studio().project.id).not.toBe(hubProjectId);
    expect(studio().project.clipCount).toBe(0);

    await userEvent.click(screen.getByTestId('anchor-sample-project'));
    await waitFor(() => expect(studio().project.clipCount).toBe(3), { timeout: 20_000 });
    const disposableId = studio().project.id;
    expect(disposableId).not.toBe(hubProjectId);

    await userEvent.clear(screen.getByTestId('sprite-name'));
    await userEvent.type(screen.getByTestId('sprite-name'), 'Disposable Test Project');
    await userEvent.click(screen.getByTestId('sprite-save'));
    await waitFor(() => expect(studio().project.saved).toBe(true));

    // Open Project Library and confirm both cards render with real nonzero PNG thumbnails
    await goto('#/library');
    expect(await screen.findByTestId('page-library')).toBeInTheDocument();
    expect(screen.getByTestId('library-grid')).toHaveAttribute('data-count', '2');
    expect(screen.getByTestId(`library-card-title-${hubProjectId}`)).toHaveTextContent('Contract Hub Project');
    expect(screen.getByTestId(`library-card-title-${disposableId}`)).toHaveTextContent('Disposable Test Project');
    expect(Number(screen.getByTestId(`library-thumb-${hubProjectId}`).getAttribute('data-bytes'))).toBeGreaterThan(100);
    expect(studio().library.count).toBe(2);

    const beforeDeleteHubHashes = await studio().read.assetHashes(hubProjectId);
    expect(beforeDeleteHubHashes.found).toBe(true);
    expect(beforeDeleteHubHashes.thumbnail?.bytes).toBeGreaterThan(100);
    expect(beforeDeleteHubHashes.thumbnail?.width).toBeGreaterThan(0);

    // Cancel delete keeps both projects
    await userEvent.click(screen.getByTestId(`library-delete-${disposableId}`));
    await userEvent.click(screen.getByTestId(`library-delete-cancel-${disposableId}`));
    expect(screen.getByTestId(`library-card-${disposableId}`)).toBeInTheDocument();

    // Confirm delete removes ONLY Disposable Test Project; Contract Hub Project is untouched
    await userEvent.click(screen.getByTestId(`library-delete-${disposableId}`));
    await userEvent.click(screen.getByTestId(`library-delete-confirm-${disposableId}`));
    await waitFor(() => expect(screen.queryByTestId(`library-card-${disposableId}`)).not.toBeInTheDocument());

    expect(screen.getByTestId(`library-card-${hubProjectId}`)).toBeInTheDocument();
    expect(await listProjects()).toHaveLength(1);
    const afterDeleteHubHashes = await studio().read.assetHashes(hubProjectId);
    expect(afterDeleteHubHashes.anchor?.rgbaHash).toBe(beforeDeleteHubHashes.anchor?.rgbaHash);
    expect(afterDeleteHubHashes.clips.map((c) => c.frames.map((f) => f.rgbaHash))).toEqual(
      beforeDeleteHubHashes.clips.map((c) => c.frames.map((f) => f.rgbaHash)),
    );

    // Reopen Contract Hub Project from its card restores the matching project id and data (not a blank project)
    await userEvent.click(screen.getByTestId(`library-open-${hubProjectId}`));
    await waitFor(() => expect(screen.getByTestId('page-sprites')).toBeInTheDocument(), { timeout: 20_000 });
    expect(studio().project).toMatchObject({
      id: hubProjectId,
      name: 'Contract Hub Project',
      clipCount: 3,
      frameCount: 9,
      saved: true,
    });
    expect(await getActiveProjectId()).toBe(hubProjectId);
    expect(googleCalls).toHaveLength(0);
  }, 30_000);

  it('survives same-session reload with anchor, strip, aligned frames, manual boxes, nondefault alignment/pivot and preview fps intact (VAL-CROSS-003, VAL-SPRITE-011)', async () => {
    const { urls, googleCalls } = stubFetch();
    window.location.hash = '#/sprites';
    const firstMount = render(<App />);
    await waitFor(() => expect(studio().ready).toBe(true));

    // Load keyless sample sprite project
    const user = userEvent.setup();
    await user.click(screen.getByTestId('anchor-sample-project'));
    await waitFor(() => expect(studio().project.clipCount).toBe(3), { timeout: 20_000 });
    await waitFor(() => expect(screen.queryByTestId('anchor-busy')).not.toBeInTheDocument());

    // Rename to Contract Reload Project
    const nameInput = screen.getByTestId('sprite-name') as HTMLInputElement;
    await user.click(nameInput);
    await user.clear(nameInput);
    await user.type(nameInput, 'Contract Reload Project');
    expect(nameInput.value).toBe('Contract Reload Project');

    // Switch to Slice and align, edit a manual box on the active clip, and set nondefault alignment
    await userEvent.click(within(screen.getByTestId('wizard-step-slice')).getByRole('button'));
    await screen.findByTestId('box-editor');

    const idleClip = studio().sprite.clips.find((c) => c.name === 'idle')!;
    await userEvent.click(screen.getByTestId(`clip-edit-boxes-${idleClip.id}`));
    await waitFor(() => expect(screen.getByTestId('editor-box-0-x')).toBeInTheDocument());

    const xInput = screen.getByTestId('editor-box-0-x') as HTMLInputElement;
    const origX = Number(xInput.value);
    const nextX = Math.max(0, origX - 2);
    await userEvent.clear(xInput);
    await userEvent.type(xInput, String(nextX));
    await userEvent.click(screen.getByTestId('editor-apply'));
    await waitFor(() => expect(studio().sprite.clips.find((c) => c.id === idleClip.id)?.manualBoxes?.[0]?.x).toBe(nextX), {
      timeout: 20_000,
    });

    await userEvent.click(screen.getByTestId('align-horizontal-alpha-centroid'));
    await waitFor(() => expect(studio().sprite.align.horizontal).toBe('alpha-centroid'), { timeout: 20_000 });
    const paddingInput = screen.getByTestId('align-padding');
    await userEvent.clear(paddingInput);
    await userEvent.type(paddingInput, '8');
    await waitFor(() => expect(studio().sprite.align.padding).toBe(8), { timeout: 20_000 });

    // Switch to Preview step, set nondefault fps (18), disable loop, scrub to frame 2
    await userEvent.click(within(screen.getByTestId('wizard-step-preview')).getByRole('button'));
    await screen.findByTestId('preview-canvas');
    const fpsInput = screen.getByTestId('preview-fps');
    await userEvent.clear(fpsInput);
    await userEvent.type(fpsInput, '18');
    await waitFor(() => expect(studio().sprite.preview.fps).toBe(18));

    await userEvent.click(screen.getByTestId('preview-loop'));
    expect(studio().sprite.preview.loop).toBe(false);

    await userEvent.click(screen.getByTestId('preview-thumb-2'));
    expect(studio().sprite.preview.frameIndex).toBe(2);

    // Save project
    await userEvent.click(screen.getByTestId('sprite-save'));
    await waitFor(() => expect(studio().project.saved).toBe(true));

    // Capture full pre-reload state & IndexedDB hashes
    const preProjectId = studio().project.id;
    const preSprite = structuredClone(studio().sprite);
    const preRecords = await studio().read.projects();
    const preHashes = await studio().read.assetHashes(preProjectId);
    const fetchesBeforeReload = urls.length;

    // Simulate same-session browser reload: unmount, wipe in-memory stores (NOT IndexedDB), remount at #/sprites
    firstMount.unmount();
    resetStudio();
    window.location.hash = '#/sprites';
    registerShellAutomation();

    render(<App />);
    await waitFor(() => expect(studio().ready).toBe(true), { timeout: 20_000 });

    // Active project is automatically restored with exact pixels, boxes, alignment, pivot, and fps, with zero network calls
    expect(urls.length).toBe(fetchesBeforeReload);
    expect(googleCalls).toHaveLength(0);
    expect(studio().project).toMatchObject({
      id: preProjectId,
      name: 'Contract Reload Project',
      clipCount: 3,
      frameCount: 9,
      saved: true,
    });
    expect(studio().sprite.step).toBe('preview');
    expect(studio().sprite.anchor.approved?.hash).toBe(preSprite.anchor.approved?.hash);
    expect(studio().sprite.anchor.approved?.width).toBe(preSprite.anchor.approved?.width);
    expect(studio().sprite.anchor.approved?.height).toBe(preSprite.anchor.approved?.height);
    expect(studio().sprite.strip.sources.map((s) => [s.assetId, s.hash, s.width, s.height])).toEqual(
      preSprite.strip.sources.map((s) => [s.assetId, s.hash, s.width, s.height]),
    );
    expect(studio().sprite.align).toMatchObject({
      cell: preSprite.align.cell,
      pivot: { x: 0.5, y: 1 },
      horizontal: 'alpha-centroid',
      padding: 8,
    });
    expect(studio().sprite.preview).toMatchObject({
      clip: preSprite.preview.clip,
      frameIndex: 2,
      frameHash: preSprite.preview.frameHash,
      fps: 18,
      loop: false,
    });
    const postIdle = studio().sprite.clips.find((c) => c.id === idleClip.id)!;
    const preIdle = preSprite.clips.find((c) => c.id === idleClip.id)!;
    expect(postIdle.manualBoxes).toEqual(preIdle.manualBoxes);
    expect(postIdle.frameHashes).toEqual(preIdle.frameHashes);

    const postRecords = await studio().read.projects();
    const postHashes = await studio().read.assetHashes(preProjectId);
    expect(postRecords[0]?.thumbnail.rgbaHash).toBe(preRecords[0]?.thumbnail.rgbaHash);
    expect(postHashes).toEqual(preHashes);
  }, 30_000);

  it('ProjectChooser lists saved projects and the built-in sample and loads either without mutating Sprite Generator state', async () => {
    stubFetch();
    // Save one project first via the wizard
    window.location.hash = '#/sprites';
    const wiz = render(<App />);
    await waitFor(() => expect(studio().ready).toBe(true));
    await userEvent.click(screen.getByTestId('anchor-sample-project'));
    await waitFor(() => expect(studio().project.clipCount).toBe(3), { timeout: 20_000 });
    await userEvent.clear(screen.getByTestId('sprite-name'));
    await userEvent.type(screen.getByTestId('sprite-name'), 'Arena Hero');
    const savedId = studio().project.id;
    await userEvent.click(screen.getByTestId('sprite-save'));
    await waitFor(() => expect(studio().project.saved).toBe(true));

    // Reset Sprite Generator to a fresh empty project (so we prove ProjectChooser does not mutate it)
    await userEvent.click(screen.getByTestId('sprite-reset'));
    const blankEditorId = useSprite.getState().projectId;
    wiz.unmount();

    const selections: ChosenSpriteProject[] = [];
    render(<ProjectChooser onSelect={(chosen) => selections.push(chosen)} />);

    const savedBtn = await screen.findByTestId(`project-chooser-saved-${savedId}`);
    expect(within(savedBtn).getByText('Arena Hero')).toBeInTheDocument();

    // Pick saved project
    await userEvent.click(savedBtn);
    await waitFor(() => expect(selections).toHaveLength(1), { timeout: 20_000 });
    expect(selections[0]).toMatchObject({ source: 'saved', id: savedId, name: 'Arena Hero' });
    expect(selections[0]!.clips).toHaveLength(3);
    const roles = resolveArenaClips(selections[0]!);
    expect(roles.run?.name).toBe('walk');
    expect(roles.idle?.name).toBe('idle');
    expect(roles.jump?.name).toBe('jump');

    // Pick built-in keyless sample
    await userEvent.click(screen.getByTestId('project-chooser-sample'));
    await waitFor(() => expect(selections).toHaveLength(2), { timeout: 20_000 });
    expect(selections[1]!.source).toBe('sample');
    expect(selections[1]!.clips).toHaveLength(3);

    // Sprite Generator working project stayed untouched
    expect(useSprite.getState().projectId).toBe(blankEditorId);
    expect(useSprite.getState().clips).toHaveLength(0);
  }, 30_000);
});
