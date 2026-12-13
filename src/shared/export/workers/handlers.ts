import { runExport } from '../files';
import { toErrorPayload, type ExportWorkerRequest, type WorkerResponse } from './protocol';

export interface HandledExportRequest {
  response: WorkerResponse;
  /** Buffers the response owns outright; the worker moves them instead of copying. */
  transfer: ArrayBuffer[];
}

/** The whole behaviour of the export worker. It never throws: a failure becomes a response with `ok: false`. */
export function handleExportRequest(request: ExportWorkerRequest): HandledExportRequest {
  const id = (request as { id: number }).id;
  try {
    switch (request.op) {
      case 'exportFile': {
        const file = runExport(request.payload);
        return { response: { id, ok: true, result: file }, transfer: [file.bytes.buffer] };
      }
      default:
        throw new TypeError(`Unknown export operation "${String((request as { op?: unknown }).op)}".`);
    }
  } catch (error) {
    return { response: { id, ok: false, error: toErrorPayload(error) }, transfer: [] };
  }
}
