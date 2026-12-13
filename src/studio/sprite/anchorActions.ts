import {
  GeminiError,
  buildAnchorRequest,
  describeGeminiError,
  generate,
} from '../../shared/gemini';
import { SAMPLE_ANCHOR_ID } from '../samples/sampleProject';
import { sampleUrl } from '../samples/manifest';
import { useSampleProject } from '../samples/sampleProjectStore';
import { useSamples } from '../samples/samplesStore';
import { useAnchorFlow, type AnchorFailure, type GenerationAttempt, type LocalWork } from './anchorFlow';
import { MAX_ANCHOR_BYTES, bytesFromBase64, candidateFromBytes, inspectAnchor } from './pipeline';
import { useSprite } from './spriteStore';

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Runs one local import. Only one runs at a time, and a failure shows its reason and changes nothing else. */
async function runLocal(work: LocalWork, task: () => Promise<void>): Promise<void> {
  const flow = useAnchorFlow;
  if (flow.getState().busy !== null || flow.getState().generation.status === 'running') return;
  flow.setState({ busy: work, importError: null });
  try {
    await task();
  } catch (error) {
    flow.setState({ importError: messageOf(error) });
  } finally {
    flow.setState({ busy: null });
  }
}

/** The standalone sample anchor: Fox Mechanic becomes the candidate, ready to approve. Never calls Google. */
export function loadSampleAnchor(): Promise<void> {
  return runLocal('sample', async () => {
    await useSamples.getState().load();
    const { manifest, error } = useSamples.getState();
    if (!manifest) throw new Error(`The sample library could not load: ${error ?? 'no manifest'}.`);
    const asset = manifest.assets.find((candidate) => candidate.id === SAMPLE_ANCHOR_ID);
    if (!asset) throw new Error(`The sample manifest has no "${SAMPLE_ANCHOR_ID}" asset.`);
    const url = sampleUrl(asset.file);
    const response = await globalThis.fetch(url);
    if (!response.ok) throw new Error(`The sample file ${url} answered HTTP ${response.status}.`);
    const candidate = await candidateFromBytes(new Uint8Array(await response.arrayBuffer()), {
      source: 'sample',
      label: asset.name,
      sampleId: asset.id,
    });
    if (candidate.image.width !== asset.width || candidate.image.height !== asset.height) {
      throw new Error(`${url} decodes to ${candidate.image.width}x${candidate.image.height}, but the manifest says ${asset.width}x${asset.height}.`);
    }
    useSprite.getState().stageCandidate(candidate);
  });
}

/** The full sample sprite project (anchor plus idle, walk and jump clips) becomes the project in progress. */
export function loadFullSample(): Promise<void> {
  return runLocal('sample-project', async () => {
    const sample = await useSampleProject.getState().ensure();
    const stats = await inspectAnchor(sample.anchor.image);
    useSprite.getState().adoptSampleProject(sample, stats);
  });
}

/** An uploaded image becomes the candidate. The file is read in this browser and goes nowhere else. */
export function importAnchorFile(file: File): Promise<void> {
  return runLocal('upload', async () => {
    if (file.size > MAX_ANCHOR_BYTES) throw new RangeError(`${file.name} is larger than 25 MB.`);
    let candidate;
    try {
      candidate = await candidateFromBytes(new Uint8Array(await file.arrayBuffer()), {
        source: 'upload',
        label: file.name,
        fileName: file.name,
      });
    } catch (error) {
      if (error instanceof RangeError) throw error;
      throw new Error(`${file.name} could not be read as an image: ${messageOf(error)}`, { cause: error });
    }
    useSprite.getState().stageCandidate(candidate);
  });
}

function failureFrom(error: GeminiError): AnchorFailure {
  return {
    kind: error.kind,
    status: error.status,
    code: error.code,
    message:
      error.kind === 'missing_key'
        ? 'Generating needs a Google Gemini API key, and none is saved in this browser. Nothing was sent to Google.'
        : describeGeminiError(error),
    upstreamMessage: error.kind === 'missing_key' || error.kind === 'busy' ? null : error.upstreamMessage,
    noPaidAccess: error.noPaidAccess,
  };
}

function attemptFrom(error: GeminiError | null, status: number | null, code: string | null): GenerationAttempt {
  return {
    operation: 'anchor',
    at: Date.now(),
    outcome: error ? error.kind : 'ok',
    status,
    code,
    reachedNetwork: error === null || (error.kind !== 'missing_key' && error.kind !== 'busy'),
  };
}

/**
 * One user-pressed Generate or Regenerate: a single priced call through the shared client, tagged with the
 * project id so the ledger entry links to this project. A success only stages a candidate; a failure leaves
 * the approved anchor and the current candidate exactly as they were. Nothing is retried.
 */
export async function generateAnchor(prompt: string): Promise<void> {
  const flow = useAnchorFlow;
  const { generation, busy } = flow.getState();
  if (generation.status === 'running' || busy !== null) return;
  const text = prompt.trim();
  if (text === '') {
    flow.setState({ promptNotice: 'Describe the character first. Nothing was sent.' });
    return;
  }

  const projectId = useSprite.getState().projectId;
  const startedAt = Date.now();
  flow.setState((state) => ({
    promptNotice: null,
    generation: {
      ...state.generation,
      status: 'running',
      attempts: state.generation.attempts + 1,
      lastPrompt: text,
      startedAt,
      finishedAt: null,
      failure: null,
    },
  }));

  const finish = (patch: { status: 'succeeded' | 'failed'; failure: AnchorFailure | null }, attempt: GenerationAttempt) =>
    flow.setState((state) => ({
      generation: { ...state.generation, ...patch, finishedAt: Date.now(), log: [...state.generation.log, attempt] },
    }));

  try {
    const result = await generate(buildAnchorRequest({ prompt: text }), { projectId });
    const first = result.images[0];
    if (!first) throw new GeminiError('no_image', 'Google answered without an image.', { code: 'no_image' });
    let candidate;
    try {
      candidate = await candidateFromBytes(bytesFromBase64(first.data), { source: 'generated', label: text, prompt: text });
    } catch (cause) {
      throw new GeminiError('no_image', `Google returned an image this browser could not read: ${messageOf(cause)}`, {
        code: 'no_image',
        cause,
      });
    }
    useSprite.getState().stageCandidate(candidate);
    finish({ status: 'succeeded', failure: null }, attemptFrom(null, result.ledger.httpStatus, null));
  } catch (error) {
    const failure =
      error instanceof GeminiError
        ? error
        : new GeminiError('network', `Unexpected failure: ${messageOf(error)}`, { code: 'network', cause: error });
    finish({ status: 'failed', failure: failureFrom(failure) }, attemptFrom(failure, failure.status, failure.code));
  }
}
