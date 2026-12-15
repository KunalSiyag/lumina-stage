import 'fake-indexeddb/auto';
import { Blob as NodeBlob } from 'node:buffer';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LoadedProject } from '../../../../src/shared/store';
import type { HydratedSpriteProject } from '../../../../src/studio/library/types';
import { inProcessPipelineClient } from '../../../fixtures/pipeline-worker';

const mocks = vi.hoisted(() => ({
  loadProjectOverride: null as ((id: string, orig: (id: string) => Promise<LoadedProject | undefined>) => Promise<LoadedProject | undefined>) | null,
  decodeProjectOverride: null as
    | ((loaded: LoadedProject, orig: (loaded: LoadedProject) => Promise<HydratedSpriteProject>) => Promise<HydratedSpriteProject>)
    | null,
  loadProjectCalls: [] as string[],
  decodeProjectCalls: [] as string[],
}));

vi.mock('../../../../src/shared/pipeline/workers', async () => {
  const actual = await vi.importActual<typeof import('../../../../src/shared/pipeline/workers')>(
    '../../../../src/shared/pipeline/workers',
  );
  return { ...actual, createPipelineClient: () => inProcessPipelineClient() };
});

vi.mock('../../../../src/shared/store', async () => {
  const actual = await vi.importActual<typeof import('../../../../src/shared/store')>('../../../../src/shared/store');
  return {
    ...actual,
    loadProject: (id: string) => {
      mocks.loadProjectCalls.push(id);
      if (mocks.loadProjectOverride) return mocks.loadProjectOverride(id, actual.loadProject);
      return actual.loadProject(id);
    },
  };
});

vi.mock('../../../../src/studio/library/projectCodec', async () => {
  const actual = await vi.importActual<typeof import('../../../../src/studio/library/projectCodec')>(
    '../../../../src/studio/library/projectCodec',
  );
  return {
    ...actual,
    decodeLoadedProject: (loaded: LoadedProject) => {
      mocks.decodeProjectCalls.push(loaded.project.id);
      if (mocks.decodeProjectOverride) return mocks.decodeProjectOverride(loaded, actual.decodeLoadedProject);
      return actual.decodeLoadedProject(loaded);
    },
  };
});

import { StoreError, deleteStudioDatabase, getActiveProjectId } from '../../../../src/shared/store';
import { App } from '../../../../src/studio/App';
import { readAssetHashes, readProjects } from '../../../../src/studio/library';
import { registerShellAutomation } from '../../../../src/studio/shell';
import { useSampleProject } from '../../../../src/studio/samples/sampleProjectStore';
import { useSprite } from '../../../../src/studio/sprite/spriteStore';
import { resetStudio } from '../helpers';
import { stubCanvas, stubFetch } from '../sprite/wizardHelpers';

type Studio = {
  ready: boolean;
  route: { name: string; path: string; params: Record<string, string> };
  project: { id: string; name: string; clipCount: number; frameCount: number; saved: boolean };
  library: {
    status: string;
    count: number;
    activeProjectId: string | null;
    projects: Array<{ id: string; name: string; clipCount: number; frameCount: number; active: boolean }>;
  };
  sprite: {
    step: string;
    projectId: string;
    name: string;
    origin: string;
    anchor: { approved: { assetId: string; hash: string } | null };
    align: { padding: number; horizontal: string };
    clips: Array<{ id: string; name: string; fps: number; frameHashes: string[] }>;
    export: { baseName: string; clipOrder: string[] };
  };
  read: {
    projects: () => ReturnType<typeof readProjects>;
    assetHashes: (id: string) => ReturnType<typeof readAssetHashes>;
    activeProjectId: () => Promise<string | null>;
  };
};

const studio = () => (window as unknown as { __studio: Studio }).__studio;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function goto(hash: string) {
  await act(async () => {
    window.location.hash = hash;
    await new Promise((resolve) => setTimeout(resolve, 25));
  });
}

async function settle(ms = 80) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

function stubObjectUrls() {
  let seq = 0;
  vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:test-nav-${++seq}`);
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
}

/** Creates and saves a named sample project in the mounted App, returning its id. */
async function createAndSaveSample(
  user: ReturnType<typeof userEvent.setup>,
  name: string,
  options: { padding?: number; reorderWalkFirst?: boolean; idleFps?: number } = {},
): Promise<string> {
  await user.click(within(screen.getByTestId('wizard-step-anchor')).getByRole('button'));
  await user.click(screen.getByTestId('anchor-sample-project'));
  await waitFor(() => expect(studio().project.clipCount).toBe(3), { timeout: 20_000 });
  await waitFor(() => expect(screen.queryByTestId('anchor-busy')).not.toBeInTheDocument());

  const nameInput = screen.getByTestId('sprite-name');
  await user.clear(nameInput);
  await user.type(nameInput, name);

  if (options.padding !== undefined) {
    await user.click(within(screen.getByTestId('wizard-step-slice')).getByRole('button'));
    await screen.findByTestId('align-padding');
    const pad = screen.getByTestId('align-padding');
    await user.clear(pad);
    await user.type(pad, String(options.padding));
    await waitFor(() => expect(studio().sprite.align.padding).toBe(options.padding), { timeout: 20_000 });
  }

  if (options.idleFps !== undefined) {
    const idleClip = useSprite.getState().clips.find((c) => c.name === 'idle')!;
    useSprite.getState().updateClipPlayback(idleClip.id, { fps: options.idleFps });
  }

  if (options.reorderWalkFirst) {
    await user.click(within(screen.getByTestId('wizard-step-export')).getByRole('button'));
    const walkClip = useSprite.getState().clips.find((c) => c.name === 'walk')!;
    await user.click(screen.getByTestId(`export-clip-up-${walkClip.id}`));
    expect(studio().sprite.export.clipOrder[0]).toBe('walk');
  }

  const projectId = studio().project.id;
  await user.click(screen.getByTestId('sprite-save'));
  await waitFor(() => expect(studio().project.saved).toBe(true), { timeout: 20_000 });
  return projectId;
}

beforeEach(async () => {
  vi.stubGlobal('Blob', NodeBlob);
  mocks.loadProjectOverride = null;
  mocks.decodeProjectOverride = null;
  mocks.loadProjectCalls = [];
  mocks.decodeProjectCalls = [];
  await deleteStudioDatabase();
  resetStudio();
  stubCanvas();
  stubObjectUrls();
  registerShellAutomation();
});

afterEach(async () => {
  mocks.loadProjectOverride = null;
  mocks.decodeProjectOverride = null;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await deleteStudioDatabase();
});

describe('SpriteWizard project navigation & route sync regressions', () => {
  it('adopts full sample on bare #/sprites route without reverting to saved A after reopening A from Library', async () => {
    stubFetch();
    const user = userEvent.setup();
    window.location.hash = '#/sprites';
    const mounted = render(<App />);
    await waitFor(() => expect(studio().ready).toBe(true));

    const idA = await createAndSaveSample(user, 'Saved Alpha');
    const preHashesA = await studio().read.assetHashes(idA);

    // Reopen A from Project Library (lands on #/sprites/<idA>)
    await goto('#/library');
    await user.click(await screen.findByTestId(`library-open-${idA}`));
    await waitFor(() => expect(screen.getByTestId('page-sprites')).toBeInTheDocument(), { timeout: 20_000 });
    await waitFor(() => expect(studio().route.path).toBe(`/sprites/${idA}`));
    expect(studio().project.id).toBe(idA);
    expect(await getActiveProjectId()).toBe(idA);

    // Click Load sample sprite project while on #/sprites/<idA>
    await user.click(screen.getByTestId('anchor-sample-project'));
    await waitFor(() => expect(studio().project.id).not.toBe(idA), { timeout: 20_000 });
    await settle();

    // Must remain the unsaved editable sample on the bare wizard route, NOT revert to A
    const sampleId = studio().project.id;
    expect(sampleId).not.toBe(idA);
    expect(studio().project).toMatchObject({ name: 'Fox Mechanic sample', clipCount: 3, frameCount: 9, saved: false });
    expect(studio().sprite.origin).toBe('sample-project');
    expect(studio().route.path).toBe('/sprites');
    expect(studio().route.params).toEqual({});
    expect(studio().library.activeProjectId).toBeNull();
    expect(await studio().read.activeProjectId()).toBeNull();

    // Editing the sample works without snapping back to A
    const nameInput = screen.getByTestId('sprite-name');
    await user.clear(nameInput);
    await user.type(nameInput, 'Edited Unsaved Sample');
    await settle();
    expect(studio().project.id).toBe(sampleId);
    expect(studio().project.name).toBe('Edited Unsaved Sample');
    expect(studio().route.path).toBe('/sprites');

    // Saved A in IndexedDB is completely untouched
    const postHashesA = await studio().read.assetHashes(idA);
    expect(postHashesA.anchor?.rgbaHash).toBe(preHashesA.anchor?.rgbaHash);
    expect((await studio().read.projects()).find((p) => p.id === idA)?.name).toBe('Saved Alpha');

    // Reloading bare #/sprites does not resurrect A
    mounted.unmount();
    resetStudio();
    window.location.hash = '#/sprites';
    registerShellAutomation();
    render(<App />);
    await waitFor(() => expect(studio().ready).toBe(true), { timeout: 20_000 });
    expect(studio().project.id).not.toBe(idA);
    expect(studio().project.clipCount).toBe(0);
  }, 40_000);

  it('Start over from #/sprites/<savedA> resets to a blank project on #/sprites and does not restore A after reload', async () => {
    stubFetch();
    const user = userEvent.setup();
    window.location.hash = '#/sprites';
    const firstMount = render(<App />);
    await waitFor(() => expect(studio().ready).toBe(true));

    const idA = await createAndSaveSample(user, 'Saved Alpha');

    // Open A from Project Library -> #/sprites/<idA>
    await goto('#/library');
    await user.click(await screen.findByTestId(`library-open-${idA}`));
    await screen.findByTestId('page-sprites', {}, { timeout: 20_000 });
    await waitFor(() => expect(studio().route.path).toBe(`/sprites/${idA}`), { timeout: 20_000 });
    expect(studio().project.id).toBe(idA);

    // Click Start over — must not trigger a racey reload of A
    mocks.loadProjectCalls = [];
    await user.click(screen.getByTestId('sprite-reset'));
    await waitFor(() => expect(studio().route.path).toBe('/sprites'));
    await settle(250);
    expect(mocks.loadProjectCalls).toEqual([]);

    // Must remain blank on bare #/sprites with activeProjectId cleared
    expect(studio().project.id).not.toBe(idA);
    expect(studio().project.clipCount).toBe(0);
    expect(studio().project.saved).toBe(false);
    expect(studio().sprite.anchor.approved).toBeNull();
    expect(studio().route.path).toBe('/sprites');
    expect(studio().library.activeProjectId).toBeNull();
    expect(await studio().read.activeProjectId()).toBeNull();

    // Reload at current hash (#/sprites) must NOT restore A
    const reloadHash = window.location.hash;
    firstMount.unmount();
    resetStudio();
    window.location.hash = reloadHash;
    registerShellAutomation();

    render(<App />);
    await waitFor(() => expect(studio().ready).toBe(true), { timeout: 20_000 });
    expect(studio().project.id).not.toBe(idA);
    expect(studio().project.clipCount).toBe(0);
    expect(studio().sprite.anchor.approved).toBeNull();
    expect(await studio().read.activeProjectId()).toBeNull();
    // Saved A is still preserved in the library
    expect(studio().library.projects.map((p) => p.id)).toEqual([idA]);
  }, 40_000);

  it('switches from saved A to saved B in both ExportStep chooser branches, persists across reload, and honors Library and Back/Forward', async () => {
    stubFetch();
    const user = userEvent.setup();
    window.location.hash = '#/sprites';
    const firstMount = render(<App />);
    await waitFor(() => expect(studio().ready).toBe(true));

    // Create two distinct saved projects A and B
    const idA = await createAndSaveSample(user, 'Hero Alpha', { padding: 4, idleFps: 9 });
    await user.click(screen.getByTestId('sprite-reset'));
    const idB = await createAndSaveSample(user, 'Hero Beta', { padding: 8, idleFps: 20, reorderWalkFirst: true });

    const preHashesA = await studio().read.assetHashes(idA);
    const preHashesB = await studio().read.assetHashes(idB);

    // Reopen A from Project Library -> #/sprites/<idA>
    await goto('#/library');
    await user.click(await screen.findByTestId(`library-open-${idA}`));
    await screen.findByTestId('page-sprites', {}, { timeout: 20_000 });
    await waitFor(() => expect(studio().route.path).toBe(`/sprites/${idA}`), { timeout: 20_000 });
    expect(studio().project.id).toBe(idA);
    expect(studio().project.name).toBe('Hero Alpha');

    // Go to Export step and switch to B via export-saved-chooser (ready branch)
    await user.click(within(await screen.findByTestId('wizard-step-export')).getByRole('button'));
    await screen.findByTestId(`export-saved-chooser-saved-${idB}`);
    await user.click(screen.getByTestId(`export-saved-chooser-saved-${idB}`));
    await waitFor(() => expect(studio().project.id).toBe(idB), { timeout: 20_000 });
    await settle();

    // Editor, route, step, and activeProjectId must all be B (not snapped back to A)
    expect(studio().project).toMatchObject({ id: idB, name: 'Hero Beta', saved: true });
    expect(studio().sprite.step).toBe('export');
    expect(studio().sprite.export.clipOrder).toEqual(['walk', 'idle', 'jump']);
    expect(studio().sprite.align.padding).toBe(8);
    expect(studio().route.path).toBe(`/sprites/${idB}`);
    expect(studio().library.activeProjectId).toBe(idB);
    expect(await studio().read.activeProjectId()).toBe(idB);

    // Browser Back returns to A; Forward returns to B
    await act(async () => {
      window.history.back();
      await new Promise((resolve) => setTimeout(resolve, 60));
    });
    await waitFor(() => expect(studio().project.id).toBe(idA), { timeout: 20_000 });
    expect(studio().route.path).toBe(`/sprites/${idA}`);
    expect(studio().project.name).toBe('Hero Alpha');
    expect(studio().sprite.align.padding).toBe(4);
    expect(await studio().read.activeProjectId()).toBe(idA);

    await act(async () => {
      window.history.forward();
      await new Promise((resolve) => setTimeout(resolve, 60));
    });
    await waitFor(() => expect(studio().project.id).toBe(idB), { timeout: 20_000 });
    expect(studio().route.path).toBe(`/sprites/${idB}`);
    expect(studio().project.name).toBe('Hero Beta');
    expect(await studio().read.activeProjectId()).toBe(idB);

    // Reload at #/sprites/<idB> keeps B active and open
    const reloadHash = window.location.hash;
    firstMount.unmount();
    resetStudio();
    window.location.hash = reloadHash;
    registerShellAutomation();

    const secondMount = render(<App />);
    await waitFor(() => expect(studio().ready).toBe(true), { timeout: 20_000 });
    expect(studio().project).toMatchObject({ id: idB, name: 'Hero Beta', saved: true });
    expect(studio().route.path).toBe(`/sprites/${idB}`);
    expect(studio().sprite.align.padding).toBe(8);
    expect(studio().sprite.clips.find((c) => c.name === 'idle')?.fps).toBe(20);
    expect(await studio().read.activeProjectId()).toBe(idB);

    // Test the empty ExportStep chooser branch (export-empty-chooser)
    await user.click(screen.getByTestId('sprite-reset'));
    await settle();
    await user.click(within(screen.getByTestId('wizard-step-export')).getByRole('button'));
    expect(await screen.findByTestId('step-export')).toHaveAttribute('data-state', 'empty');
    await user.click(screen.getByTestId(`export-empty-chooser-saved-${idA}`));
    await waitFor(() => expect(studio().project.id).toBe(idA), { timeout: 20_000 });
    await settle();

    expect(studio().project).toMatchObject({ id: idA, name: 'Hero Alpha', saved: true });
    expect(studio().sprite.step).toBe('export');
    expect(studio().route.path).toBe(`/sprites/${idA}`);
    expect(studio().library.activeProjectId).toBe(idA);
    expect(await studio().read.activeProjectId()).toBe(idA);

    // Returning through Project Library opens B cleanly
    await goto('#/library');
    await user.click(await screen.findByTestId(`library-open-${idB}`));
    await screen.findByTestId('page-sprites', {}, { timeout: 20_000 });
    await waitFor(() => expect(studio().project.id).toBe(idB), { timeout: 20_000 });
    expect(studio().route.path).toBe(`/sprites/${idB}`);
    expect(await studio().read.activeProjectId()).toBe(idB);

    // Also exercise export-empty-chooser when currently on #/sprites/<savedAnchorOnly> (saved project with 0 aligned clips)
    await user.click(screen.getByTestId('sprite-reset'));
    await settle();
    await user.click(screen.getByTestId('anchor-sample'));
    await waitFor(() => expect(screen.getByTestId('anchor-preview')).toHaveAttribute('data-kind', 'candidate'), { timeout: 20_000 });
    await user.click(screen.getByTestId('anchor-approve'));
    await user.clear(screen.getByTestId('sprite-name'));
    await user.type(screen.getByTestId('sprite-name'), 'Anchor Only Gamma');
    const idC = studio().project.id;
    await user.click(screen.getByTestId('sprite-save'));
    await waitFor(() => expect(studio().project.saved).toBe(true), { timeout: 20_000 });

    await goto('#/library');
    await user.click(await screen.findByTestId(`library-open-${idC}`));
    await screen.findByTestId('page-sprites', {}, { timeout: 20_000 });
    await waitFor(() => expect(studio().route.path).toBe(`/sprites/${idC}`), { timeout: 20_000 });
    await user.click(within(await screen.findByTestId('wizard-step-export')).getByRole('button'));
    expect(await screen.findByTestId('step-export')).toHaveAttribute('data-state', 'empty');
    await user.click(screen.getByTestId(`export-empty-chooser-saved-${idB}`));
    await waitFor(() => expect(studio().project.id).toBe(idB), { timeout: 20_000 });
    await settle();
    expect(studio().route.path).toBe(`/sprites/${idB}`);
    expect(studio().sprite.step).toBe('export');
    expect(studio().library.activeProjectId).toBe(idB);
    expect(await studio().read.activeProjectId()).toBe(idB);

    // Both A and B kept their own intact data
    const postHashesA = await studio().read.assetHashes(idA);
    const postHashesB = await studio().read.assetHashes(idB);
    expect(postHashesA.clips.map((c) => c.frames.map((f) => f.rgbaHash))).toEqual(
      preHashesA.clips.map((c) => c.frames.map((f) => f.rgbaHash)),
    );
    expect(postHashesB.clips.map((c) => c.frames.map((f) => f.rgbaHash))).toEqual(
      preHashesB.clips.map((c) => c.frames.map((f) => f.rgbaHash)),
    );
    const records = await studio().read.projects();
    expect(records.find((p) => p.id === idA)).toMatchObject({ name: 'Hero Alpha', alignment: { padding: 4 } });
    expect(records.find((p) => p.id === idB)).toMatchObject({ name: 'Hero Beta', alignment: { padding: 8 } });
    secondMount.unmount();
  }, 50_000);

  it('does not let stale async open or sample load undo a later navigation', async () => {
    stubFetch();
    const user = userEvent.setup();
    window.location.hash = '#/sprites';
    render(<App />);
    await waitFor(() => expect(studio().ready).toBe(true));

    const idA = await createAndSaveSample(user, 'Slow Alpha');
    await user.click(screen.getByTestId('sprite-reset'));
    const idB = await createAndSaveSample(user, 'Fast Beta');
    await user.click(screen.getByTestId('sprite-reset'));
    await settle();

    // Hold decode of A while allowing B to decode immediately
    const gateA = deferred<HydratedSpriteProject>();
    let origDecodeA: Promise<HydratedSpriteProject> | null = null;
    mocks.decodeProjectOverride = (loaded, orig) => {
      if (loaded.project.id === idA) {
        origDecodeA = orig(loaded);
        return gateA.promise;
      }
      return orig(loaded);
    };

    // Start navigating to A (in-flight), then immediately navigate to B
    await goto(`#/sprites/${idA}`);
    await waitFor(() => expect(origDecodeA).not.toBeNull());
    await goto(`#/sprites/${idB}`);
    await waitFor(() => expect(studio().project.id).toBe(idB), { timeout: 20_000 });
    expect(studio().route.path).toBe(`/sprites/${idB}`);
    expect(await studio().read.activeProjectId()).toBe(idB);

    // Resolve stale A decode: must NOT overwrite B or change route or activeProjectId
    gateA.resolve(await origDecodeA!);
    await settle();

    expect(studio().project.id).toBe(idB);
    expect(studio().project.name).toBe('Fast Beta');
    expect(studio().route.path).toBe(`/sprites/${idB}`);
    expect(await studio().read.activeProjectId()).toBe(idB);

    // Now test stale full-sample load cancelled by navigating to A
    mocks.decodeProjectOverride = null;
    const origEnsure = useSampleProject.getState().ensure;
    const sampleGate = deferred<Awaited<ReturnType<typeof origEnsure>>>();
    const realSamplePromise = origEnsure();
    useSampleProject.setState({ ensure: () => sampleGate.promise });

    await user.click(screen.getByTestId('anchor-sample-project'));
    // While sample is pending, navigate to saved A
    await goto(`#/sprites/${idA}`);
    await waitFor(() => expect(studio().project.id).toBe(idA), { timeout: 20_000 });

    // Finish stale sample promise: must NOT replace A or reset route to bare #/sprites
    sampleGate.resolve(await realSamplePromise);
    useSampleProject.setState({ ensure: origEnsure });
    await settle();

    expect(studio().project.id).toBe(idA);
    expect(studio().project.name).toBe('Slow Alpha');
    expect(studio().route.path).toBe(`/sprites/${idA}`);
    expect(await studio().read.activeProjectId()).toBe(idA);

    // Stale ExportStep ProjectChooser selection cancelled when user navigates away before load finishes
    await user.click(within(screen.getByTestId('wizard-step-export')).getByRole('button'));
    await screen.findByTestId(`export-saved-chooser-saved-${idB}`);
    const chooserGateB = deferred<HydratedSpriteProject>();
    let origChooserDecodeB: Promise<HydratedSpriteProject> | null = null;
    mocks.decodeProjectOverride = (loaded, orig) => {
      if (loaded.project.id === idB && !origChooserDecodeB) {
        origChooserDecodeB = orig(loaded);
        return chooserGateB.promise;
      }
      return orig(loaded);
    };
    await user.click(screen.getByTestId(`export-saved-chooser-saved-${idB}`));
    await waitFor(() => expect(origChooserDecodeB).not.toBeNull());
    await goto('#/library');
    expect(await screen.findByTestId('page-library')).toBeInTheDocument();

    chooserGateB.resolve(await origChooserDecodeB!);
    mocks.decodeProjectOverride = null;
    await settle();

    // Must remain on #/library with A still active (stale chooser must not hijack navigation)
    expect(studio().route.path).toBe('/library');
    expect(studio().project.id).toBe(idA);
    expect(await studio().read.activeProjectId()).toBe(idA);
  }, 40_000);

  it('reports a stable error on decode or storage failure without looping, and permits a new attempt after leaving and revisiting', async () => {
    stubFetch();
    const user = userEvent.setup();
    window.location.hash = '#/sprites';
    const firstMount = render(<App />);
    await waitFor(() => expect(studio().ready).toBe(true));

    const idA = await createAndSaveSample(user, 'Recoverable Project');
    await user.click(screen.getByTestId('sprite-reset'));
    await settle();

    // 1. Controlled decode failure on in-app navigation to #/sprites/<idA>
    mocks.loadProjectCalls = [];
    mocks.decodeProjectCalls = [];
    mocks.decodeProjectOverride = async () => {
      throw new Error('Corrupt PNG chunk in saved asset');
    };

    await goto(`#/sprites/${idA}`);
    expect(await screen.findByTestId('sprite-save-error')).toHaveTextContent('Corrupt PNG chunk in saved asset');
    expect(screen.queryByTestId('sprite-route-notice')).not.toBeInTheDocument();

    // Wait several ticks: must NOT enter an unbounded retry loop
    await settle(160);
    expect(mocks.loadProjectCalls.filter((id) => id === idA)).toHaveLength(1);
    expect(mocks.decodeProjectCalls.filter((id) => id === idA)).toHaveLength(1);

    // Dismissing the error banner must NOT trigger a retry
    await user.click(screen.getByTestId('sprite-save-error-dismiss'));
    expect(screen.queryByTestId('sprite-save-error')).not.toBeInTheDocument();
    await settle(100);
    expect(mocks.loadProjectCalls.filter((id) => id === idA)).toHaveLength(1);

    // Leaving to bare #/sprites and revisiting permits ONE new attempt (now failing with StoreError('storage'))
    mocks.decodeProjectOverride = null;
    mocks.loadProjectOverride = async () => {
      throw new StoreError('storage', 'IndexedDB transaction aborted');
    };
    await goto('#/sprites');
    await goto(`#/sprites/${idA}`);
    expect(await screen.findByTestId('sprite-save-error')).toHaveTextContent('IndexedDB transaction aborted');
    expect(screen.queryByTestId('sprite-route-notice')).not.toBeInTheDocument();
    await settle(160);
    expect(mocks.loadProjectCalls.filter((id) => id === idA)).toHaveLength(2);

    // Leaving to #/library and revisiting once storage recovers opens the project cleanly
    mocks.loadProjectOverride = null;
    await goto('#/library');
    expect(await screen.findByTestId('page-library')).toBeInTheDocument();
    await goto(`#/sprites/${idA}`);
    await waitFor(() => expect(studio().project.id).toBe(idA), { timeout: 20_000 });
    expect(screen.queryByTestId('sprite-save-error')).not.toBeInTheDocument();
    expect(studio().project.name).toBe('Recoverable Project');
    expect(mocks.loadProjectCalls.filter((id) => id === idA)).toHaveLength(3);

    // 2. Direct boot/reload onto #/sprites/<idA> with storage failure also attempts strictly once
    firstMount.unmount();
    resetStudio();
    mocks.loadProjectCalls = [];
    mocks.loadProjectOverride = async () => {
      throw new StoreError('storage', 'Boot storage read failed');
    };
    window.location.hash = `#/sprites/${idA}`;
    registerShellAutomation();

    render(<App />);
    await waitFor(() => expect(studio().ready).toBe(true), { timeout: 20_000 });
    expect(await screen.findByTestId('sprite-save-error')).toHaveTextContent('Boot storage read failed');
    expect(screen.queryByTestId('sprite-route-notice')).not.toBeInTheDocument();
    await settle(160);
    expect(mocks.loadProjectCalls.filter((id) => id === idA)).toHaveLength(1);

    // Leave to #/library and revisit after healing -> succeeds on new attempt
    mocks.loadProjectOverride = null;
    await goto('#/library');
    await goto(`#/sprites/${idA}`);
    await waitFor(() => expect(studio().project.id).toBe(idA), { timeout: 20_000 });
    expect(screen.queryByTestId('sprite-save-error')).not.toBeInTheDocument();
    expect(mocks.loadProjectCalls.filter((id) => id === idA)).toHaveLength(2);
  }, 45_000);

  it('preserves explicit deep links on boot and missing-project handling without retry loops', async () => {
    stubFetch();
    const user = userEvent.setup();
    window.location.hash = '#/sprites';
    const firstMount = render(<App />);
    await waitFor(() => expect(studio().ready).toBe(true));

    const idA = await createAndSaveSample(user, 'Active Alpha');
    await user.click(screen.getByTestId('sprite-reset'));
    const idB = await createAndSaveSample(user, 'Deep Link Beta');
    // Make A active before rebooting to #/sprites/<idB>
    await goto('#/library');
    await user.click(await screen.findByTestId(`library-open-${idA}`));
    await waitFor(() => expect(studio().project.id).toBe(idA), { timeout: 20_000 });

    // Explicit deep link to B overrides active A on boot
    firstMount.unmount();
    resetStudio();
    mocks.loadProjectCalls = [];
    window.location.hash = `#/sprites/${idB}`;
    registerShellAutomation();

    const secondMount = render(<App />);
    await waitFor(() => expect(studio().ready).toBe(true), { timeout: 20_000 });
    expect(studio().project).toMatchObject({ id: idB, name: 'Deep Link Beta', saved: true });
    expect(await studio().read.activeProjectId()).toBe(idB);
    await settle(100);
    expect(mocks.loadProjectCalls.filter((id) => id === idB)).toHaveLength(1);

    // Missing-project deep link shows notice and falls back to active project B without looping
    secondMount.unmount();
    resetStudio();
    mocks.loadProjectCalls = [];
    window.location.hash = '#/sprites/proj-does-not-exist';
    registerShellAutomation();

    render(<App />);
    await waitFor(() => expect(studio().ready).toBe(true), { timeout: 20_000 });
    expect(screen.getByTestId('sprite-route-notice')).toHaveTextContent('proj-does-not-exist');
    expect(studio().project.id).toBe(idB);
    await settle(100);
    expect(mocks.loadProjectCalls.filter((id) => id === 'proj-does-not-exist')).toHaveLength(1);
  }, 45_000);
});
