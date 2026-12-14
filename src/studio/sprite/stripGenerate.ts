import { GeminiError, getGeminiState, generate } from '../../shared/gemini';
import { useAnchorFlow } from './anchorFlow';
import { asGeminiError, attemptFrom, failureFrom, localFailure, messageOf, type GenerationAttempt, type GenerationFailure } from './failure';
import { useLedgerStore } from './ledgerStore';
import { bytesFromBase64, decodeBytes } from './pipeline';
import { useSprite } from './spriteStore';
import { useStripFlow } from './stripFlow';
import { adoptStrip } from './stripImport';
import { assembleStripRequest } from './stripRequest';

/**
 * One user-pressed Generate: the approved anchor and a layout guide drawn here go out in a single priced call
 * through the shared client, tagged with the project id so the ledger entry links to this project. A success
 * adds the returned image to the project as a strip; a failure leaves every strip and the anchor as they were.
 * Nothing is retried.
 */
export async function generateStrip(): Promise<void> {
  const flow = useStripFlow;
  const { generation, busy, prompt, frameCount } = flow.getState();
  if (generation.status === 'running' || busy !== null || getGeminiState().inFlight || useAnchorFlow.getState().generation.status === 'running') return;
  const text = prompt.trim();
  if (text === '') {
    flow.setState({ promptNotice: 'Describe the animation first. Nothing was sent.' });
    return;
  }
  const { anchor, projectId } = useSprite.getState();
  if (!anchor) {
    flow.setState({ promptNotice: 'Approve an anchor first: every strip uses it as the identity reference. Nothing was sent.' });
    return;
  }

  flow.setState((state) => ({
    promptNotice: null,
    generation: {
      ...state.generation,
      status: 'running',
      attempts: state.generation.attempts + 1,
      lastPrompt: text,
      startedAt: Date.now(),
      finishedAt: null,
      failure: null,
    },
  }));
  const finish = (patch: { status: 'succeeded' | 'failed'; failure: GenerationFailure | null }, attempt: GenerationAttempt) =>
    flow.setState((state) => ({
      generation: { ...state.generation, ...patch, finishedAt: Date.now(), log: [...state.generation.log, attempt] },
    }));

  let assembled;
  try {
    assembled = await assembleStripRequest({ prompt: text, frameCount, anchor });
  } catch (error) {
    const failure = localFailure(`The request could not be prepared in this browser, so nothing was sent: ${messageOf(error)}`);
    finish({ status: 'failed', failure }, attemptFrom('strip', failure));
    return;
  }
  flow.setState({ lastRequest: assembled.summary });

  try {
    const result = await generate(assembled.request, { projectId });
    const first = result.images[0];
    if (!first) throw new GeminiError('no_image', 'Google answered without an image.', { code: 'no_image' });
    let decoded;
    try {
      decoded = await decodeBytes(bytesFromBase64(first.data), 'a strip');
    } catch (cause) {
      throw new GeminiError('no_image', `Google returned an image this browser could not read: ${messageOf(cause)}`, { code: 'no_image', cause });
    }
    await adoptStrip({ origin: 'generated', label: text, prompt: text, image: decoded.image, hash: decoded.hash, requestedCount: frameCount });
    finish({ status: 'succeeded', failure: null }, attemptFrom('strip', null));
  } catch (error) {
    const failure = failureFrom(asGeminiError(error));
    finish({ status: 'failed', failure }, attemptFrom('strip', failure));
  } finally {
    void useLedgerStore.getState().refresh();
  }
}
