import fs from 'node:fs';
import path from 'node:path';
import { vi } from 'vitest';
import { resetAutomation } from '../../../src/studio/automation';
import { resetRenderedRoute } from '../../../src/studio/router';
import { useLibrary } from '../../../src/studio/library/libraryStore';
import { useProjectPersistence } from '../../../src/studio/library/projectActions';
import { useSampleProject } from '../../../src/studio/samples/sampleProjectStore';
import { DEFAULT_ANCHOR_PROMPT, idleGeneration, useAnchorFlow } from '../../../src/studio/sprite/anchorFlow';
import { useEditorFlow } from '../../../src/studio/sprite/editorFlow';
import { resetExportClient } from '../../../src/studio/sprite/exportClient';
import { useExportFlow } from '../../../src/studio/sprite/exportFlow';
import { useLedgerStore } from '../../../src/studio/sprite/ledgerStore';
import { usePixelFlow } from '../../../src/studio/sprite/pixelFlow';
import { usePreviewFlow } from '../../../src/studio/sprite/previewFlow';
import { DEFAULT_REPAIR_PROMPT, useRepairFlow } from '../../../src/studio/sprite/repairFlow';
import { useRepairHistory } from '../../../src/studio/sprite/repairHistory';
import { useSprite } from '../../../src/studio/sprite/spriteStore';
import { DEFAULT_FRAME_COUNT, DEFAULT_STRIP_PROMPT, useStripFlow } from '../../../src/studio/sprite/stripFlow';
import { useSamples } from '../../../src/studio/samples/samplesStore';
import { useKeyStore } from '../../../src/studio/state/keyStore';
import { useTestGeneration } from '../../../src/studio/state/testGeneration';
import { useUi } from '../../../src/studio/state/ui';

export const demoManifestText = fs.readFileSync(path.resolve(__dirname, '../../../public/demo/manifest.json'), 'utf8');

/** Production-like environment: no dev proxy probe, empty storage, fresh stores and registry. */
export function resetStudio(): void {
  vi.stubEnv('DEV', false);
  localStorage.clear();
  window.location.hash = '';
  resetAutomation();
  resetRenderedRoute();
  useUi.setState({ keyPanelOpen: false });
  useKeyStore.setState({ present: false, devProxy: false });
  useTestGeneration.setState({ status: 'idle', failure: null, image: null, chargedUsd: null });
  useSamples.setState({ status: 'idle', error: null, manifest: null, selectedId: null, filter: 'all', images: {} });
  useSampleProject.setState({ status: 'idle', error: null, project: null });
  useSprite.getState().reset();
  useAnchorFlow.setState({ busy: null, importError: null, promptNotice: null, prompt: DEFAULT_ANCHOR_PROMPT, generation: idleGeneration() });
  useStripFlow.setState({
    busy: null,
    importError: null,
    notice: null,
    promptNotice: null,
    prompt: DEFAULT_STRIP_PROMPT,
    frameCount: DEFAULT_FRAME_COUNT,
    generation: idleGeneration(),
    slices: {},
    guide: null,
    lastRequest: null,
  });
  useEditorFlow.getState().reset();
  usePreviewFlow.getState().reset();
  useRepairFlow.setState({
    selectedStripId: null,
    selectedCellIndex: null,
    prompt: DEFAULT_REPAIR_PROMPT,
    includeAnchor: true,
    busy: null,
    localError: null,
    promptNotice: null,
    notice: null,
    maskPreview: null,
    lastRequest: null,
    generation: idleGeneration(),
  });
  useRepairHistory.getState().reset();
  usePixelFlow.getState().reset();
  useExportFlow.getState().reset();
  resetExportClient();
  useLedgerStore.getState().reset();
  useLibrary.getState().reset();
  useProjectPersistence.getState().reset();
}

/** A fetch stub that answers the sample manifest and fails any other request loudly. */
export function stubManifestFetch() {
  const fetchMock = vi.fn((input: string | URL | Request) => {
    const url = String(input);
    if (url.endsWith('demo/manifest.json')) {
      return Promise.resolve(new Response(demoManifestText, { status: 200, headers: { 'content-type': 'application/json' } }));
    }
    return Promise.reject(new Error(`Unexpected request in a keyless test: ${url}`));
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}
