import { toErrorPayload, type WorkerErrorPayload, type WorkerResponse } from '../../pipeline/workers/protocol';
import type { ExportFile, ExportRequest } from '../files';

export { toErrorPayload, type WorkerErrorPayload, type WorkerResponse };

/** Every operation the export worker offers, with the payload it takes and the value it resolves to. */
export interface ExportWorkerOps {
  exportFile: { payload: ExportRequest; result: ExportFile };
}

export type ExportWorkerOp = keyof ExportWorkerOps;

export type ExportWorkerRequest = { [K in ExportWorkerOp]: { id: number; op: K; payload: ExportWorkerOps[K]['payload'] } }[ExportWorkerOp];
