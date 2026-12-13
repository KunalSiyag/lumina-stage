import { createWorkerClient, type WorkerClient } from './client';

export { createWorkerClient, type WorkerClient, type WorkerLike } from './client';
export { handleRequest } from './handlers';
export type { WorkerOp, WorkerOps, WorkerRequest, WorkerResponse } from './protocol';

/** A client backed by the real pipeline worker. Nothing runs until the first call. */
export function createPipelineClient(): WorkerClient {
  return createWorkerClient(() => new Worker(new URL('./pipeline.worker.ts', import.meta.url), { type: 'module' }));
}
