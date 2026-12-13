import { createWorkerClient, type WorkerClient } from '../../pipeline/workers/client';
import type { ExportWorkerOps } from './protocol';

export { handleExportRequest } from './handlers';
export type { ExportWorkerOp, ExportWorkerOps, ExportWorkerRequest } from './protocol';

/** A client backed by the real export worker. Nothing runs until the first call; the export file's bytes come back by transfer. */
export function createExportClient(): WorkerClient<ExportWorkerOps> {
  return createWorkerClient<ExportWorkerOps>(() => new Worker(new URL('./export.worker.ts', import.meta.url), { type: 'module' }));
}
