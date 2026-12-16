import { GeminiError, generate, getGeminiState } from '../../shared/gemini';
import { newProjectId } from '../../shared/store';
import { useLibrary } from '../library/libraryStore';
import { asGeminiError, failureFrom, localFailure, messageOf, type GenerationFailure } from '../sprite/failure';
import { useLedgerStore } from '../sprite/ledgerStore';
import { MAX_ANCHOR_PIXELS, bytesFromBase64 } from '../sprite/pipeline';
import { TURNAROUND_DIRECTIONS } from './directions';
import { useTurnaroundGeneration, type ReturnedImage, type TurnaroundGeneration } from './generationStore';
import { TurnaroundSheetError, viewsFromSheet } from './turnaroundBuild';
import { saveGeneratedTurnaround } from './turnaroundLibrary';
import { assembleTurnaroundRequest } from './turnaroundRequest';
import type { TurnaroundSet } from './turnaroundSample';
import { turnaroundPipeline, useTurnaround } from './turnaroundStore';

function unusableSheet(error: TurnaroundSheetError): GenerationFailure {
  const figures = `${error.found} ${error.found === 1 ? 'figure' : 'figures'}`;
  return {
    kind: 'no_image',
    status: 200,
    code: 'unusable_sheet',
    message: `Google returned an image, but it holds ${figures} instead of ${error.requested} separate views, so no turnaround was made and nothing was saved. The call is on the ledger; you can download what Google returned.`,
    upstreamMessage: null,
    noPaidAccess: false,
  };
}

/**
 * One user-pressed Generate: the chosen reference and an eight-cell layout guide go out in a single priced call
 * through the shared client, never retried. A usable answer is cut into the eight views, saved as a new project
 * and shown in the viewer; any failure leaves the viewer, the sample and the saved projects as they were.
 */
export async function generateTurnaround(): Promise<void> {
  const store = useTurnaroundGeneration;
  const { generation, reference, prompt } = store.getState();
  if (generation.status === 'running' || getGeminiState().inFlight) return;
  if (!reference) {
    store.setState({ referenceNotice: 'Choose a reference image first: every view is drawn from it. Nothing was sent.' });
    return;
  }

  const projectId = newProjectId();
  const update = (patch: Partial<TurnaroundGeneration>) => store.setState((state) => ({ generation: { ...state.generation, ...patch } }));
  store.setState((state) => ({
    referenceNotice: null,
    generation: {
      ...state.generation,
      status: 'running',
      attempts: state.generation.attempts + 1,
      projectId,
      request: null,
      failure: null,
      result: null,
      returned: null,
      startedAt: Date.now(),
      finishedAt: null,
    },
  }));
  const fail = (failure: GenerationFailure, returned: ReturnedImage | null = null) =>
    update({ status: 'failed', failure, returned, finishedAt: Date.now() });

  const client = turnaroundPipeline();
  let assembled;
  try {
    assembled = await assembleTurnaroundRequest({ reference, prompt, client });
  } catch (error) {
    fail(localFailure(`The request could not be prepared in this browser, so nothing was sent: ${messageOf(error)}`));
    return;
  }
  update({ request: assembled.summary });

  try {
    const result = await generate(assembled.request, { projectId });
    const first = result.images[0];
    if (!first) throw new GeminiError('no_image', 'Google answered without an image.', { code: 'no_image' });

    const png = bytesFromBase64(first.data);
    let decoded;
    try {
      const copy = png.slice();
      decoded = await client.call('decode', { bytes: copy }, [copy.buffer]);
    } catch (cause) {
      throw new GeminiError('no_image', `Google returned an image this browser could not read: ${messageOf(cause)}`, { code: 'no_image', cause });
    }
    const { image } = decoded;
    const returned = (figures: number): ReturnedImage => ({
      width: image.width,
      height: image.height,
      figures,
      mimeType: first.mimeType,
      bytes: png as Uint8Array<ArrayBuffer>,
    });
    if (image.width * image.height > MAX_ANCHOR_PIXELS) {
      fail(localFailure(`Google returned a ${image.width} x ${image.height} image, larger than this browser cuts (4096 x 4096). Nothing was saved.`), returned(0));
      return;
    }

    let sheet;
    try {
      sheet = await viewsFromSheet(client, image, TURNAROUND_DIRECTIONS);
    } catch (error) {
      if (error instanceof TurnaroundSheetError) {
        fail(unusableSheet(error), returned(error.found));
        return;
      }
      fail(localFailure(`Google returned an image, but this browser could not cut it into views: ${messageOf(error)} Nothing was saved.`), returned(0));
      return;
    }

    const name = `${reference.name} turnaround`;
    const referenceInfo = { source: reference.source, projectId: reference.projectId, name: reference.name, hash: reference.hash };
    let saved;
    try {
      saved = await saveGeneratedTurnaround(
        {
          projectId,
          name,
          sheet: image,
          sheetDirections: TURNAROUND_DIRECTIONS,
          cell: sheet.cell,
          views: sheet.views,
          reference: { ...referenceInfo, image: reference.image, label: reference.label },
          prompt: prompt.trim(),
          interactionId: result.interactionId,
        },
        client,
      );
    } catch (error) {
      fail(localFailure(`Google returned eight usable views, but this browser could not save them: ${messageOf(error)} Nothing was added to your projects.`), returned(8));
      return;
    }

    const set: TurnaroundSet = {
      source: {
        kind: 'generated',
        projectId: saved.id,
        name: saved.name,
        sheetDirections: [...TURNAROUND_DIRECTIONS],
        reference: referenceInfo,
        createdAt: saved.createdAt,
      },
      cell: sheet.cell,
      views: sheet.views,
    };
    useTurnaround.getState().showSet(set);
    await store.getState().refreshLibrary();
    update({
      status: 'succeeded',
      failure: null,
      finishedAt: Date.now(),
      result: {
        projectId: saved.id,
        name: saved.name,
        directions: sheet.views.map((view) => view.direction),
        viewHashes: sheet.views.map((view) => view.hash),
        cell: { ...sheet.cell },
      },
    });
    void useLibrary.getState().refresh();
  } catch (error) {
    fail(failureFrom(asGeminiError(error)));
  } finally {
    void useLedgerStore.getState().refresh();
  }
}
